import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const temurin = '21.0.13.1_2';
const temurinTag = 'jdk-21.0.13.1%2B2';
const runtimes = [
  { arch: 'arm64', upstream: 'aarch64', hash: '848feb1906c7de79de4f8391636042193fbd46eff86e26299506c4656f62c260' },
  { arch: 'x64', upstream: 'x64', hash: '10cee6ba4cd83fd4613a3f0bb3ef9dddd68c68d5f3ccfcc7e456707c9e1eafe0' },
] as const;

async function run(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
  if (await child.exited) throw new Error(`${command[0]} could not prepare the bundled AgentScope runtime`);
}

async function integrity(path: string, sha256: string) {
  const file = Bun.file(path);
  if (!await file.exists()) return false;
  const digest = new Bun.CryptoHasher('sha256');
  const reader = file.stream().getReader();
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) digest.update(chunk.value);
  } finally { reader.releaseLock(); }
  return digest.digest('hex') === sha256;
}

export async function packageHarness(pluginRoot: string, packageRoot: string) {
  const source = join(pluginRoot, 'harness');
  const output = join(packageRoot, 'harness');
  const downloads = join(source, 'build', 'downloads');
  await mkdir(downloads, { recursive: true });
  await run(['mvn', '-B', '-ntp', 'package'], source);
  await Bun.write(join(output, 'worker.jar'), Bun.file(join(source, 'build', 'worker.jar')));
  await Promise.all(runtimes.map(async ({ arch, upstream, hash }) => {
    const archive = join(downloads, `temurin-darwin-${arch}.tar.gz`);
    if (!await integrity(archive, hash)) {
      const temp = `${archive}.${process.pid}.tmp`;
      try {
        await run(['curl', '--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '180',
          '--output', temp, `https://github.com/adoptium/temurin21-binaries/releases/download/${temurinTag}/OpenJDK21U-jre_${upstream}_mac_hotspot_${temurin}.tar.gz`], source);
        if (!await integrity(temp, hash)) throw new Error(`SHA-256 mismatch for Temurin ${arch}`);
        await rename(temp, archive);
      } finally { await rm(temp, { force: true }); }
    }
    const runtime = join(output, `darwin-${arch}`);
    await mkdir(runtime, { recursive: true });
    await run(['tar', '-xzf', archive, '-C', runtime, '--strip-components', '3', 'jdk-21.0.13.1+2-jre/Contents/Home'], source);
    if (!await Bun.file(join(runtime, 'bin/java')).exists()) throw new Error(`Missing Java runtime for ${arch}`);
  }));
}
