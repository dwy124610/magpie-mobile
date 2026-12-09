import { copyFile, cp, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import plugin from '../packages/plugin/package.json';
import { fileURLToPath } from 'node:url';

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
    // These npm archives omit their release's upstream LICENSE.
    if (!files.length && version === '1.8.0' && /^@earendil-works\/pi-(agent-core|ai|schema)$/.test(name)) {
      files.push(join(pluginRoot, 'licenses', 'pi-1.8.0-LICENSE'));
      if (name === '@earendil-works/pi-schema') files.push(join(root, 'THIRD_PARTY_NOTICES', 'typebox-LICENSE'));
    }
    if (!files.length && name === 'saxes' && version === '6.0.0') files.push(join(pluginRoot, 'licenses', 'saxes-6.0.0-LICENSE'));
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
    // Pi contains a computed lazy import. Missing static imports still fail the build.
    allowUnresolved: [''],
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
  await Bun.write(join(packageRoot, 'src', 'page', 'bot-avatar.png'), Bun.file(join(repo, 'apps', 'mobile', 'assets', 'bot-avatar.png')));

  const chat = await Bun.build({ entrypoints: [join(pluginRoot, 'page', 'chat.ts')], target: 'browser', format: 'iife' });
  if (!chat.success || !chat.outputs[0]) throw new Error('Expected a bundled chat page script');
  await Bun.write(join(packageRoot, 'src', 'page', 'chat.js'), chat.outputs[0]);

  const relay = await Bun.build({
    entrypoints: [join(repo, 'packages', 'relay', 'src', 'cli.ts')], target: 'bun', format: 'esm', env: 'disable',
  });
  if (!relay.success || !relay.outputs[0]) throw new Error('Expected the bundled relay installer payload');
  await Bun.write(join(packageRoot, 'src', 'relay', 'relay.js'), relay.outputs[0]);
  await Bun.write(join(packageRoot, 'src', 'relay', 'install.sh'), Bun.file(join(pluginRoot, 'relay', 'install.sh')));

  const attachment = await Bun.build({
    entrypoints: [join(pluginRoot, 'src', 'bot', 'attachmentWorker.ts')],
    target: 'bun', format: 'esm', env: 'disable', allowUnresolved: [''], metafile: true,
  });
  if (!attachment.success || attachment.outputs.length !== 1 || !attachment.outputs[0] || !attachment.metafile) {
    throw new Error('Expected a bundled attachment worker and its build metadata');
  }
  const botRoot = join(packageRoot, 'src', 'bot');
  await Bun.write(join(botRoot, 'attachmentWorker.js'), attachment.outputs[0]);
  const pdfDist = resolve(fileURLToPath(import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')), '../../..');
  const pdfAssets = ['legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE'];
  for (const asset of pdfAssets) {
    const destination = join(botRoot, 'pdfjs', asset);
    await mkdir(resolve(destination, '..'), { recursive: true });
    await cp(join(pdfDist, asset), destination, { recursive: true });
  }

  const quota = await Bun.build({ entrypoints: [join(pluginRoot, 'page', 'quotaAnalysis.ts')], target: 'browser', format: 'iife' });
  if (!quota.success || !quota.outputs[0]) throw new Error('Expected a bundled quota analysis page script');
  await Bun.write(join(packageRoot, 'src', 'page', 'quotaAnalysis.js'), quota.outputs[0]);

  const manifest = {
    name: plugin.name,
    version: plugin.version,
    repository: plugin.repository,
    license: plugin.license,
    description: 'Pair Magpie Mobile with your own desktop to view quotas and manage accounts, models and routes.',
    type: plugin.type,
    main: './src/index.js',
    magpie: plugin.magpie,
    publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' },
  };
  await Bun.write(join(packageRoot, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await Bun.write(join(packageRoot, 'README.md'), Bun.file(join(repo, 'docs', 'INSTALL.md')));
  const bundledInputs = [result.metafile, attachment.metafile].flatMap(meta => Object.values(meta.outputs)
    .flatMap(file => Object.entries(file.inputs).flatMap(([path, info]) => info.bytesInOutput > 0 ? [path] : [])));
  await copyNotices(packageRoot, [...bundledInputs, join(pdfDist, 'LICENSE')]);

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
