import { copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import plugin from '../packages/plugin/package.json';

const repo = resolve(import.meta.dir, '..');
const pluginRoot = join(repo, 'packages', 'plugin');
const maxArchiveBytes = 10 * 1024 * 1024;
const output = resolve(process.env.MAGPIE_PLUGIN_OUTPUT_DIR || join(repo, 'dist', 'npm'));

async function copyNotices(packageRoot: string, inputPaths: string[]) {
  const roots = new Set<string>();
  for (const path of inputPaths) {
    const segments = resolve(repo, path).split(sep);
    const modulesIndex = segments.lastIndexOf('node_modules');
    const name = segments[modulesIndex + 1];
    if (modulesIndex < 0 || !name) continue;
    const end = modulesIndex + (name.startsWith('@') ? 3 : 2);
    roots.add(segments.slice(0, end).join(sep));
  }

  const notices = ['# Bundled third-party dependencies', ''];
  for (const root of [...roots].sort()) {
    const { name, version } = await Bun.file(join(root, 'package.json')).json() as { name: string; version: string };
    const files = (await readdir(root)).filter(file => /^(license|notice|copying)/i.test(file)).sort().map(file => join(root, file));
    if (!files.length) throw new Error(`Missing redistribution notices for ${name}@${version}`);
    const links: string[] = [];
    for (const path of files) {
      const file = path.split(sep).at(-1)!;
      const filename = `${name.replace(/^@/, '').replace('/', '-')}-${version}-${file}.txt`;
      await Bun.write(join(packageRoot, 'licenses', filename), Bun.file(path));
      links.push(`[${file}](${filename})`);
    }
    notices.push(`- ${name} ${version} (${links.join(', ')})`);
  }
  await Bun.write(join(packageRoot, 'licenses', 'README.md'), notices.join('\n') + '\n');
}

process.chdir(repo);
const staging = await mkdtemp(join(tmpdir(), 'magpie-mobile-npm-'));
const packageRoot = join(staging, plugin.name);
try {
  const result = await Bun.build({
    entrypoints: [join(pluginRoot, 'src', 'index.ts')],
    target: 'bun',
    format: 'esm',
    env: 'disable',
    metafile: true,
  });
  const [entry] = result.outputs;
  if (!result.success || result.outputs.length !== 1 || !entry || !result.metafile) {
    throw new Error('Expected one bundled plugin entry point and its build metadata');
  }

  // Preserve both import.meta.url paths in the bundle. The packaged entry is
  // two levels below package.json, with the service assets one level above it.
  await Bun.write(join(packageRoot, 'src', 'host', 'index.js'), entry);
  await Bun.write(join(packageRoot, 'src', 'index.js'), "export { default } from './host/index.js';\n");
  await Bun.write(join(packageRoot, 'src', 'hooks.ts'), Bun.file(join(pluginRoot, 'src', 'hooks.ts')));
  for (const asset of ['boot.html', 'boot.js', 'page.css']) {
    await Bun.write(join(packageRoot, 'page', asset), Bun.file(join(pluginRoot, 'page', asset)));
  }
  for (const page of ['page.html', 'page.css', 'page.js']) {
    await Bun.write(join(packageRoot, 'src', 'page', page), Bun.file(join(pluginRoot, 'page', page)));
  }
  const quota = await Bun.build({ entrypoints: [join(pluginRoot, 'page', 'quotaAnalysis.ts')], target: 'browser', format: 'iife' });
  if (!quota.success || !quota.outputs[0]) throw new Error('Expected a bundled quota analysis page script');
  await Bun.write(join(packageRoot, 'src', 'page', 'quotaAnalysis.js'), quota.outputs[0]);

  const manifest = {
    name: plugin.name,
    version: plugin.version,
    repository: plugin.repository,
    license: plugin.license,
    description: 'Pair the Magpie Mobile app to view aggregate gateway usage on macOS and Windows.',
    type: plugin.type,
    main: './src/index.js',
    magpie: plugin.magpie,
    publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' },
  };
  await Bun.write(join(packageRoot, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await copyFile(join(repo, 'LICENSE'), join(packageRoot, 'LICENSE'));
  await Bun.write(join(packageRoot, 'README.md'), Bun.file(join(repo, 'docs', 'INSTALL.md')));
  const bundledInputs = Object.values(result.metafile.outputs)
    .flatMap(file => Object.entries(file.inputs).flatMap(([path, info]) => info.bytesInOutput > 0 ? [path] : []));
  await copyNotices(packageRoot, bundledInputs);

  await mkdir(output, { recursive: true });
  const resultPack = Bun.spawnSync(['npm', 'pack', packageRoot, '--pack-destination', staging, '--ignore-scripts'], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (resultPack.exitCode !== 0) throw new Error('npm pack failed');
  const filename = `${plugin.name}-${plugin.version}.tgz`;
  const archive = join(staging, filename);
  const { size } = await stat(archive);
  if (size > maxArchiveBytes) throw new Error(`Plugin archive is ${size} bytes, exceeds the ${maxArchiveBytes}-byte limit`);
  await copyFile(archive, join(output, filename));
} finally {
  await rm(staging, { recursive: true, force: true });
}
