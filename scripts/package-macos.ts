import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import manifest from '../packages/plugin/package.json';
import { macosAgentLabel } from '../packages/plugin/src/macosProfile';

const root = resolve(import.meta.dir, '..');
const output = join(root, 'dist', 'macos');
const identifier = 'xin.dwy520ryj.magpiemobile';
const name = 'Magpie Mobile Bridge';
const release = process.argv.includes('--distribution');

function run(args: string[]) {
  const result = Bun.spawnSync(args, { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  if (result.exitCode !== 0) throw new Error(args[0] + ' failed');
}

function plist(path: string, body: string) {
  writeFileSync(path, '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n' + body + '</dict></plist>\n');
}

if (process.platform !== 'darwin' || process.arch !== 'arm64' || manifest.name !== 'magpie-plugin-mobile-full') {
  throw new Error('Build this package on Apple Silicon from the full edition');
}

const installedIdentities = Bun.spawnSync(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning']).stdout.toString();
const localIdentity = installedIdentities.match(/\b([0-9A-F]{40})\s+"Apple Development:/)?.[1];
const identity = release ? process.env.MAGPIE_MACOS_APP_IDENTITY : localIdentity;
const installerIdentity = process.env.MAGPIE_MACOS_INSTALLER_IDENTITY;
const notaryProfile = process.env.MAGPIE_MACOS_NOTARY_PROFILE;
if (!identity || (release && (!installerIdentity || !notaryProfile))) {
  throw new Error(release ? 'Configure the Developer ID Application and Installer identities and notarization profile'
    : 'An Apple Development signing identity is required for the local package');
}
const sourceCommit = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim();
if (!/^[a-f0-9]{40}$/.test(sourceCommit) ||
  (release && Bun.spawnSync(['git', 'status', '--porcelain'], { cwd: root }).stdout.length)) {
  throw new Error('Build the distribution package from the verified clean checkout');
}

const temporary = mkdtempSync(join(tmpdir(), 'magpie-mobile-macos-'));
try {
  run([process.execPath, join(root, 'scripts/package-plugin.ts')]);
  const archive = join(root, 'dist', 'npm', manifest.name + '-' + manifest.version + '.tgz');
  const app = join(temporary, 'payload', name + '.app');
  const contents = join(app, 'Contents');
  const macos = join(contents, 'MacOS');
  const resources = join(contents, 'Resources');
  const agents = join(contents, 'Library', 'LaunchAgents');
  for (const folder of [macos, resources, agents, output]) mkdirSync(folder, { recursive: true });
  run(['/usr/bin/tar', '-xzf', archive, '-C', resources]);
  const plugin = join(resources, 'plugin');
  renameSync(join(resources, 'package'), plugin);

  const bun = join(resources, 'bun');
  copyFileSync(process.execPath, bun);
  chmodSync(bun, 0o755);
  const bunTag = 'bun-v' + Bun.version;
  const license = await fetch('https://raw.githubusercontent.com/oven-sh/bun/' + bunTag + '/LICENSE.md', {
    signal: AbortSignal.timeout(15_000), redirect: 'error',
  });
  if (!license.ok) throw new Error('Could not load the bundled Bun release notices');
  writeFileSync(join(resources, 'Bun-LICENSE.md'),
    'Bun ' + Bun.revision + '\nSource: https://github.com/oven-sh/bun/tree/' + bunTag + '\n\n' + await license.text());

  for (const entry of ['bridge-agent', 'bridge-install']) {
    const result = await Bun.build({
      entrypoints: [join(root, 'scripts', 'macos-' + entry + '.ts')], target: 'bun', format: 'esm', env: 'disable',
    });
    if (!result.success || result.outputs.length !== 1) throw new Error('Could not bundle ' + entry);
    await Bun.write(join(resources, entry + '.js'), result.outputs[0]!);
  }

  const setup = join(macos, 'MagpieMobileSetup');
  run(['/usr/bin/xcrun', 'swiftc', '-parse-as-library', '-O', '-target', 'arm64-apple-macos13.0',
    join(root, 'scripts/macos/Setup.swift'), '-o', setup]);
  plist(join(contents, 'Info.plist'), [
    '<key>CFBundleIdentifier</key><string>' + identifier + '.setup</string>',
    '<key>CFBundleName</key><string>' + name + '</string>',
    '<key>CFBundleDisplayName</key><string>Magpie Mobile</string>',
    '<key>CFBundleExecutable</key><string>MagpieMobileSetup</string>',
    '<key>CFBundlePackageType</key><string>APPL</string>',
    '<key>CFBundleShortVersionString</key><string>' + manifest.version + '</string>',
    '<key>CFBundleVersion</key><string>' + manifest.version + '</string>',
    '<key>MagpieSourceCommit</key><string>' + sourceCommit + '</string>',
    '<key>LSMinimumSystemVersion</key><string>13.0</string>',
    '<key>NSHighResolutionCapable</key><true/>',
  ].join('\n'));
  plist(join(agents, macosAgentLabel + '.plist'), [
    '<key>Label</key><string>' + macosAgentLabel + '</string>',
    '<key>BundleProgram</key><string>Contents/MacOS/MagpieMobileSetup</string>',
    '<key>ProgramArguments</key><array><string>MagpieMobileSetup</string><string>--agent</string></array>',
    '<key>KeepAlive</key><true/>',
    '<key>ThrottleInterval</key><integer>4</integer>',
  ].join('\n'));

  const signing = ['/usr/bin/codesign', '--force', '--sign', identity, '--options', 'runtime',
    release ? '--timestamp' : '--timestamp=none'];
  run([...signing, '--preserve-metadata=entitlements', bun]);
  run([...signing, app]);
  run(['/usr/bin/codesign', '--verify', '--deep', '--strict', app]);

  const component = join(temporary, 'Bridge.component.pkg');
  const packageID = identifier + '.full.pkg';
  const scripts = join(temporary, 'scripts');
  mkdirSync(scripts);
  copyFileSync(join(root, 'scripts/macos/postinstall'), join(scripts, 'postinstall'));
  chmodSync(join(scripts, 'postinstall'), 0o755);
  run(['/usr/bin/pkgbuild', '--component', app, '--install-location', '/Applications', '--identifier', packageID,
    '--version', manifest.version, '--scripts', scripts, component]);
  const distribution = join(temporary, 'Distribution.xml');
  writeFileSync(distribution, '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<installer-gui-script minSpecVersion="2">\n' +
    '  <title>Magpie Mobile 全功能版</title>\n' +
    '  <options customize="never" hostArchitectures="arm64"/>\n' +
    '  <domains enable_anywhere="false" enable_localSystem="false" enable_currentUserHome="true"/>\n' +
    '  <volume-check><allowed-os-versions><os-version min="13.0"/></allowed-os-versions></volume-check>\n' +
    '  <choices-outline><line choice="default"><line choice="bridge"/></line></choices-outline>\n' +
    '  <choice id="default"/><choice id="bridge" visible="false"><pkg-ref id="' + packageID + '"/></choice>\n' +
    '  <pkg-ref id="' + packageID + '" version="' + manifest.version + '">Bridge.component.pkg</pkg-ref>\n' +
    '</installer-gui-script>\n');
  const packagePath = join(output, 'MagpieMobileFull-' + manifest.version + '-arm64' + (release ? '' : '-local') + '.pkg');
  run(['/usr/bin/productbuild', '--distribution', distribution, '--package-path', temporary,
    ...(release ? ['--sign', installerIdentity!] : []), packagePath]);
  if (release) {
    run(['/usr/bin/xcrun', 'notarytool', 'submit', packagePath, '--keychain-profile', notaryProfile!, '--wait']);
    run(['/usr/bin/xcrun', 'stapler', 'staple', packagePath]);
    run(['/usr/bin/xcrun', 'stapler', 'validate', packagePath]);
    run(['/usr/sbin/pkgutil', '--check-signature', packagePath]);
  }
  console.log(packagePath);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
