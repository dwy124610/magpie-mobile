import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import * as os from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsePairUri } from '@magpie-mobile/protocol';
import pluginManifest from '../packages/plugin/package.json';

// The package runs as shipped. Only interface discovery/hostname are supplied by the
// fixture because cloud runners cannot enumerate a Mac's Wi-Fi adapters.
async function child() {
  const { mock } = await import('bun:test');
  const nativeOs = { ...os };
  mock.module('node:os', () => ({ ...nativeOs,
    hostname: () => 'Packaged plugin fixture',
    networkInterfaces: () => ({ en0: [{ address: '192.168.20.4', family: 'IPv4', internal: false,
      netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: '192.168.20.4/24' }] }),
  }));
  const [, , , packageRoot, configDir, pagePort, relayPort] = process.argv;
  assert(packageRoot && configDir && pagePort && relayPort);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const { default: plugin } = await import(pathToFileURL(join(packageRoot, 'src', 'index.js')).href);
  assert.equal(plugin.id, 'magpie-plugin-mobile');
  const keepAlive = setInterval(() => {}, 1_000);
  process.once('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
  await plugin.server({ directory: configDir }, { port: Number(pagePort), relayUrl: `ws://127.0.0.1:${relayPort}` });
}

async function verify() {
  const archive = resolve(process.argv[2] ?? join(import.meta.dir, '..', 'dist', 'npm', `${pluginManifest.name}-${pluginManifest.version}.tgz`));
  const temporary = mkdtempSync(join(os.tmpdir(), 'magpie-package-verify-'));
  const reservations = [0, 1].map(() => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() }));
  const [pagePort, relayPort] = reservations.map(server => server.port!);
  assert(pagePort && relayPort);
  await Promise.all(reservations.map(server => server.stop(true)));
  const today = { calls: 1, errors: 0, input: 3, output: 2, cache_read: 0, cache_write: 0, cost: 0, unpriced: 0 };
  const gateway = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url);
    switch (url.pathname) {
      case '/api/hello': return Response.json({ name: 'magpie', version: 'package-fixture' });
      case '/v1/magpie/usage': return Response.json({ ...today, period: url.searchParams.get('period'), bucket: 'day', series: [] });
      case '/v1/magpie/quotas':
        return Response.json({ data: [{ provider: 'fixture', user: 'fixture@example.invalid', kind: 'subscription',
          plan: 'Fixture', windows: [{ name: '5h', remaining: 42 }] }] });
      case '/v1/magpie/quotas/history': return Response.json({ data: [] });
      default: return new Response(null, { status: 404 });
    }
  } });
  let processChild: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  try {
    const started = performance.now();
    const compressedBytes = statSync(archive).size;
    assert(compressedBytes <= 10 * 1024 * 1024, 'Plugin package exceeds 10 MiB');
    const unpack = Bun.spawnSync(['tar', '-xzf', archive, '-C', temporary]);
    assert.equal(unpack.exitCode, 0, 'Could not unpack the built plugin archive');
    const unpackMs = Math.round(performance.now() - started);
    const packageRoot = join(temporary, 'package');
    assert(!readdirSync(packageRoot, { recursive: true }).some(path => /(^|[\\/])(?:java(?:\.exe)?|[^\\/]+\.jar|harness)(?:[\\/]|$)/i.test(String(path))),
      'Plugin package still includes Java artifacts');
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
    assert.equal(manifest.version, pluginManifest.version);
    assert.deepEqual(manifest.repository, pluginManifest.repository);
    assert.equal(manifest.license, 'MIT');
    assert.equal(readFileSync(join(packageRoot, 'LICENSE'), 'utf8'),
      readFileSync(join(import.meta.dir, '..', 'LICENSE'), 'utf8'));
    for (const file of ['src/index.js', 'src/host/index.js', 'src/page/page.html', 'src/page/page.js', 'src/page/quotaAnalysis.js']) {
      assert(await Bun.file(join(packageRoot, file)).exists(), `Package is missing ${file}`);
    }
    const files = readdirSync(packageRoot, { recursive: true }).map(String);
    assert(!files.some(path => /(?:^|[\\/])(?:bot|pdfjs|chat\.js|install\.sh)(?:[\\/]|$)/.test(path)));
    const hostBundle = await Bun.file(join(packageRoot, 'src', 'host', 'index.js')).text();
    for (const removed of ['web-page.json', '/v1/magpie/admin', 'providers.json', 'profiles.json', 'settings.json', 'application/x-pem-file']) {
      assert(!hostBundle.includes(removed), `Marketplace bundle contains ${removed}`);
    }
    const pluginRoot = join(import.meta.dir, '..', 'packages', 'plugin');
    for (const file of ['page.html', 'page.css', 'page.js']) {
      assert.equal(await Bun.file(join(packageRoot, 'src', 'page', file)).text(),
        await Bun.file(join(pluginRoot, 'page', file)).text(), `Packaged ${file} must match the current source`);
    }
    const quota = await Bun.build({ entrypoints: [join(pluginRoot, 'page', 'quotaAnalysis.ts')], target: 'browser', format: 'iife' });
    assert(quota.success && quota.outputs[0]);
    assert.equal(await Bun.file(join(packageRoot, 'src', 'page', 'quotaAnalysis.js')).text(),
      await quota.outputs[0].text(), 'Packaged quota script must match the current source');
    const bundle = await Bun.build({ entrypoints: [join(pluginRoot, 'src', 'index.ts')],
      target: 'bun', format: 'esm', env: 'disable', metafile: true });
    assert(bundle.success && bundle.outputs.length === 1);
    assert.equal(await Bun.file(join(packageRoot, 'src', 'host', 'index.js')).text(),
      await bundle.outputs[0]!.text(), 'The package bundle must match the current plugin and embedded relay');
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of ['MAGPIE_ADDR', 'MAGPIE_EXE', 'MAGPIE_MOBILE_RELAY_PROXY', 'MAGPIE_MOBILE_ONLY_PROVIDER',
      'MAGPIE_MOBILE_ADMIN_KEY', 'MAGPIE_MOBILE_WEB_URL', 'MAGPIE_WEB_KEY']) delete env[key];
    env.MAGPIE_ADDR = `127.0.0.1:${gateway.port}`;
    const launchStarted = performance.now();
    processChild = Bun.spawn([process.execPath, import.meta.path, '--child', packageRoot, join(temporary, 'config'), String(pagePort), String(relayPort)],
      { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    const origin = `http://127.0.0.1:${pagePort}`;
    let csrf = '';
    type Status = { connected: boolean; transport: { selected: boolean; mode: string; host: string } };
    const readStatus = async () => await fetch(`${origin}/api/status`, { headers: { 'x-magpie-bridge': csrf } })
      .then(response => response.json()) as Status;
    let status: Status | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (processChild.exitCode !== null) throw new Error(`Packaged plugin exited: ${await new Response(processChild.stderr).text()}`);
      try {
        const html = await fetch(origin).then(response => response.text());
        assert(html.includes('id="transport-mode"'));
        assert(html.includes('id="quota-analysis-nav"'));
        assert(html.includes('请求数、Token 和费用汇总'));
        assert(!html.includes('与管家聊'));
        csrf = /name="bridge-session" content="([^"]+)"/.exec(html)?.[1] ?? '';
        status = await readStatus();
        if (status?.transport) break;
      } catch { /* Wait for the packaged plugin's deferred server startup. */ }
      await Bun.sleep(30);
    }
    const quotaAsset = await fetch(`${origin}/quotaAnalysis.js`);
    assert.equal(quotaAsset.status, 200);
    assert.equal(await quotaAsset.text(), await quota.outputs[0].text());
    assert.equal((await fetch(`${origin}/api/quota-analysis/usage`)).status, 403);
    const quotaHeaders = { 'x-magpie-bridge': csrf };
    const usageResponse = await fetch(origin + '/api/quota-analysis/usage', { headers: quotaHeaders });
    assert.equal(usageResponse.status, 200);
    const ledger = await usageResponse.json() as { usage: { today: { costUsd: number; costComplete: boolean; byModel: unknown[] } } };
    assert.equal(ledger.usage.today.costUsd, 0);
    assert.equal(ledger.usage.today.costComplete, true);
    assert.deepEqual(ledger.usage.today.byModel, []);
    const subscriptionResponse = await fetch(origin + '/api/quota-analysis/subscriptions', { headers: quotaHeaders });
    assert.equal(subscriptionResponse.status, 200);
    const quotaPayload = await subscriptionResponse.text();
    assert(quotaPayload.includes('"left":42') && !quotaPayload.includes('fixture@example.invalid'));
    assert.equal((await fetch(origin + '/api/quota-analysis/accounts', { headers: quotaHeaders })).status, 404);
    assert.equal(status?.transport.selected, false, 'Fresh pack should wait for a saved transport');
    assert.equal(status.connected, false);
    const saved = await fetch(`${origin}/api/transport`, {
      method: 'POST', headers: { 'x-magpie-bridge': csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'lan', lanHost: '192.168.20.4', lanPort: relayPort }),
    });
    assert.equal(saved.status, 200);
    const connectedDeadline = Date.now() + 5_000;
    while (!status.connected && Date.now() < connectedDeadline) {
      status = await readStatus();
      if (!status.connected) await Bun.sleep(30);
    }
    assert(status.connected, 'Packaged plugin did not authenticate with its embedded LAN relay');
    const bindingReadyMs = Math.round(performance.now() - launchStarted);
    assert.equal(status.transport.mode, 'lan');
    assert.equal(status.transport.host, '192.168.20.4');
    const health = await fetch(`http://127.0.0.1:${relayPort}/health`).then(response => response.json());
    assert.deepEqual(health, { ok: true, service: 'magpie-mobile-relay' });
    const pairResponse = await fetch(`${origin}/api/pair/create`, {
      method: 'POST', headers: { 'x-magpie-bridge': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ shareUsage: true }),
    });
    assert.equal(pairResponse.status, 200);
    const pair = await pairResponse.json() as { uri: string; qr: string };
    assert.equal(parsePairUri(pair.uri).relay, `ws://192.168.20.4:${relayPort}`);
    assert(pair.qr.startsWith('data:image/png;base64,'));
    console.log(JSON.stringify({ package: `${pluginManifest.name}@${manifest.version}`, unpacked: true, compressedBytes, unpackMs,
      bindingReadyMs, bindingPage: true, embeddedLanRelay: true, pairingUsesLanAddress: true, readOnlyBundle: true,
      interfaceSource: 'test fixture; physical Mac/phone not exercised' }));
  } finally {
    if (processChild && processChild.exitCode === null) { processChild.kill('SIGTERM'); await processChild.exited; }
    await gateway.stop(true);
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv[2] === '--child') await child();
  else await verify();
}
