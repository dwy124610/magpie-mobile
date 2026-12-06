import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RELAY, parsePairUri } from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { createArenaCaller } from '../packages/plugin/src/arena';
import { lanHosts, TransportSettings } from '../packages/plugin/src/transport';
import { QuotaDatabase } from '../packages/relay/src/quota';
import { startRelay } from '../packages/relay/src/server';
import { probeSnapshot } from './relay-probe';

async function until(check: () => boolean, label: string) {
  const deadline = Date.now() + 3_500;
  while (!check() && Date.now() < deadline) await Bun.sleep(20);
  if (!check()) throw new Error(label);
}

function phoneFixture() {
  const vault = new Map<string, string>();
  const phone = new Companion({
    async get(key) { return vault.get(key) ?? null; },
    async set(key, value) { vault.set(key, value); },
    async remove(key) { vault.delete(key); },
  });
  return { phone, vault, state: () => phone.store.getState(), online: () => phone.store.getState().status === 'online' };
}

function bridgeFixture(folder: string, settings: TransportSettings, select = true) {
  const disk = new IdentityStore(folder);
  if (select) settings.save(settings.draft({ mode: 'official' }));
  const mac = { macId: disk.current.macId, hostname: 'Transport QA', magpieVersion: 'QA', gatewayPort: 3425 };
  const bridge = new MobileBridge(settings, mac, disk, {
    async collect(info, revision) { return probeSnapshot(info, revision); },
    async traces() { return { items: [], inFlightCount: 0 }; },
    async execute() { return {}; },
  }, undefined, createArenaCaller(folder, disk.current.exchangeKey, 'example'));
  return { bridge, disk, connected: () => bridge.status().connected };
}

test('a fresh plugin sends no relay request until the first transport is saved', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-opt-in-'));
  let requests = 0;
  const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    requests++;
    return new Response(null, { status: 503 });
  } });
  const settings = new TransportSettings(folder, undefined, `ws://127.0.0.1:${listener.port}`);
  const { bridge } = bridgeFixture(folder, settings, false);
  try {
    bridge.start();
    expect(bridge.status().transport.selected).toBe(false);
    await expect(bridge.createPairing()).rejects.toThrow('请先选择并保存连接方式');
    await Bun.sleep(60);
    expect(requests).toBe(0);
    expect(await bridge.configureTransport({ mode: 'official' })).toMatchObject({
      switched: false, reconnected: true, status: { transport: { selected: true } },
    });
    await until(() => requests > 0, 'A saved official transport did not connect');
    expect(new TransportSettings(folder).hasSelection).toBe(true);
  } finally {
    bridge.stop();
    await listener.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a previously paired Mac without saved transport keeps its existing relay', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-legacy-'));
  const relay = startRelay({ port: 0 });
  const createSettings = () => new TransportSettings(folder, undefined, `ws://127.0.0.1:${relay.port}`);
  const old = bridgeFixture(folder, createSettings(), false);
  const mobileId = randomUUID();
  old.disk.add({ mobileId, deviceName: 'Existing phone', mobilePubKey: randomBytes(32).toString('base64url'),
    authHash: randomBytes(32).toString('base64url'), pairedAt: new Date().toISOString() });
  const { bridge, connected } = bridgeFixture(folder, createSettings(), false);
  try {
    bridge.start();
    await until(connected, 'Previously paired Mac did not reconnect');
    expect(bridge.status().devices.map(device => device.mobileId)).toEqual([mobileId]);
  } finally {
    bridge.stop();
    await relay.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'darwin')('the paired phone carries Arena requests to the fixed Mac runtime', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-arena-transport-'));
  const relay = startRelay({ port: 0 });
  const { bridge, disk, connected } = bridgeFixture(folder, new TransportSettings(folder, undefined, 'ws://127.0.0.1:' + relay.port));
  const { phone, online } = phoneFixture();
  const key = randomBytes(32).toString('base64url');
  let expected = 0;
  const runtime = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) {
    expect(new URL(request.url).pathname).toBe('/api/mobile');
    expect(request.headers.get('x-arena-mobile') === key).toBe(true);
    const input = await request.json();
    expect(input).toMatchObject({ provider: 'example', path: '/catalog', version: 1 });
    expect(input.owner).toMatch(/^[0-9a-f]{64}$/);
    expected++;
    return Response.json({ status: 200, data: '{"providers":[]}' });
  } });
  try {
    mkdirSync(join(folder, 'agent-arena'));
    const descriptor = join(folder, 'agent-arena', 'mobile-v1.json');
    writeFileSync(descriptor, JSON.stringify({ version: 1, key, port: runtime.port }), { mode: 0o600 });
    bridge.start();
    await until(connected, 'Mac did not connect');
    await phone.bind((await bridge.createPairing()).uri, 'Arena QA');
    await until(online, 'Phone did not connect');
    const request = { version: 1 as const, id: randomUUID(), path: '/catalog' };
    await expect(phone.runArena('different-host', request)).rejects.toThrow('Mac 会话');
    expect(expected).toBe(0);
    expect(await phone.runArena(disk.current.macId, request)).toEqual({ status: 200, data: '{"providers":[]}' });
    expect(expected).toBe(1);
    rmSync(descriptor);
    expect((await phone.runArena(disk.current.macId, request))?.status).toBe(503);
  } finally {
    phone.dispose();
    bridge.stop();
    await Promise.all([relay.stop(true), runtime.stop(true)]);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('two phones use separate one-time codes and stay connected to the same Mac', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-two-phones-'));
  const relay = startRelay({ port: 0 });
  const address = `ws://127.0.0.1:${relay.port}`;
  const { bridge, disk, connected } = bridgeFixture(folder, new TransportSettings(folder, undefined, address));
  const android = phoneFixture();
  const ios = phoneFixture();
  try {
    bridge.start();
    await until(connected, 'Mac did not connect');
    const first = await bridge.createPairing();
    await android.phone.bind(first.uri, 'Android');
    await until(android.online, 'Android did not connect');
    await expect(ios.phone.bind(first.uri, 'iPhone')).rejects.toThrow('绑定失败');
    expect(bridge.status().devices).toHaveLength(1);

    await ios.phone.bind((await bridge.createPairing()).uri, 'iPhone');
    await until(() => android.online() && ios.online(), 'Both phones did not stay online');
    expect(bridge.status().devices.map(device => [device.deviceName, device.online])).toEqual([['Android', true], ['iPhone', true]]);
    const results = await Promise.all([android.phone.run('state.getNow', {}), ios.phone.run('state.getNow', {})]);
    expect(results.map(result => result.snapshot?.macInfo.macId)).toEqual([disk.current.macId, disk.current.macId]);

    ios.phone.reconnect();
    await until(() => android.online() && ios.online(), 'iPhone did not reconnect alongside Android');
    const oldDevice = disk.current.pairedMobiles[0]!;
    android.phone.setForeground(false);
    await until(() => bridge.status().devices.some(device => device.mobileId === oldDevice.mobileId && !device.online), 'Mac did not observe Android going offline');
    await bridge.unbind(oldDevice.mobileId);
    expect(bridge.status().devices.map(device => device.deviceName)).toEqual(['iPhone']);
    android.phone.setForeground(true);
    await until(() => android.state().status === 'offline' && Boolean(android.state().error), 'The revoked Android binding could still authenticate');
    expect((await ios.phone.run('state.getNow', {})).snapshot?.macInfo.macId).toBe(disk.current.macId);

    await ios.phone.unbind();
    expect(bridge.status().devices).toHaveLength(0);
  } finally {
    android.phone.dispose();
    ios.phone.dispose();
    bridge.stop();
    await relay.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('official KEY gates readiness, meters data, exhausts, renews and revokes on the original binding', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-key-'));
  const path = join(folder, 'quota.sqlite');
  const quota = new QuotaDatabase(path);
  const relay = startRelay({ port: 0, quota });
  const address = `ws://127.0.0.1:${relay.port}`;
  const { bridge, disk, connected } = bridgeFixture(folder, new TransportSettings(folder, undefined, address));
  const { phone, vault, state, online } = phoneFixture();
  function cli(...args: string[]) {
    const result = Bun.spawnSync([process.execPath, new URL('../packages/relay/src/cli.ts', import.meta.url).pathname, 'key', ...args], {
      env: { ...process.env, MAGPIE_RELAY_QUOTA_DB: path }, stderr: 'pipe', stdout: 'pipe',
    });
    expect(result.exitCode).toBe(0);
    return result.stdout.toString();
  }
  try {
    const first = JSON.parse(cli('create', '--quota', '10KiB', '--label', 'Trial'));
    const second = JSON.parse(cli('create', '--quota', '1GiB'));
    expect(/^mmk_[\w-]{43}$/.test(first.key)).toBe(true);
    expect(cli('list').includes(first.key)).toBe(false);
    expect(cli('list').includes(second.key)).toBe(false);

    bridge.start();
    await until(() => bridge.status().issue.includes('需要 KEY'), 'KEY gate did not become visible');
    expect(connected()).toBe(false);
    await bridge.configureTransport({ mode: 'official', officialKey: first.key });
    await until(connected, 'Mac did not authenticate with the KEY');
    expect(statSync(join(folder, 'mobile-transport.json')).mode & 0o777).toBe(0o600);
    expect(bridge.status().transport).toMatchObject({ mode: 'official', hasOfficialKey: true });
    expect(JSON.stringify(bridge.status()).includes(first.key)).toBe(false);

    const { uri } = await bridge.createPairing();
    expect(uri.includes(first.key)).toBe(false);
    phone.setForeground(false);
    await phone.bind(uri, 'Transport phone');
    const binding = disk.current.pairedMobiles[0]!.mobileId;
    expect(JSON.stringify([...vault.values()]).includes(first.key)).toBe(false);
    expect(quota.lookup(first.key)?.usedBytes).toBe(0);
    phone.setForeground(true);
    await until(online, 'Phone never connected through official KEY');
    expect(state().snapshot?.transport).toMatchObject({ kind: 'official', quota: { quotaBytes: 10_240 } });
    await until(() => (quota.lookup(first.key)?.usedBytes ?? 0) > 0, 'Forwarded bytes were not persisted while online');

    for (let i = 0; i < 30 && online(); i++) await phone.run('state.getNow', {}).catch(() => {});
    await until(() => state().transportFailure === 'quota_exceeded', 'Phone did not keep 4008');
    await until(() => bridge.status().issue.includes('流量已用尽'), 'Mac did not report exhausted quota');
    expect(quota.lookup(first.key)).toMatchObject({ status: 'exhausted' });
    expect(quota.lookup(first.key)!.usedBytes).toBeGreaterThanOrEqual(10_240);
    phone.setForeground(false);
    phone.setForeground(true);
    expect(state().transportFailure).toBe('quota_exceeded');

    const saved = await bridge.configureTransport({ mode: 'official', officialKey: second.key });
    expect(saved).toMatchObject({ switched: false, reconnected: true });
    await until(connected, 'New KEY did not restore the Mac connection');
    expect(disk.current.pairedMobiles[0]?.mobileId).toBe(binding);
    expect(state().status).toBe('offline');
    phone.reconnect();
    await until(online, 'The original binding did not resume');
    expect(state().transportFailure).toBeNull();
    const unchanged = await bridge.configureTransport({ mode: 'official', officialKey: '' });
    expect(unchanged).toMatchObject({ switched: false, reconnected: false });
    expect((await phone.run('state.getNow', {})).snapshot?.transport?.quota?.quotaBytes).toBe(1024 ** 3);

    cli('revoke', second.keyId);
    const revokeCompleted = performance.now();
    await until(() => state().transportFailure === 'key_revoked', 'Independent CLI did not disconnect the idle phone');
    await until(() => !connected(), 'Independent CLI did not disconnect the Mac');
    // Allow one test polling interval and local scheduling after the relay's one-second check.
    expect(performance.now() - revokeCompleted).toBeLessThan(1_100);
    expect(quota.lookup(second.key)?.status).toBe('revoked');
    expect(quota.lookup(second.key)!.usedBytes).toBeGreaterThan(0);
  } finally {
    phone.dispose();
    bridge.stop();
    await relay.stop(true);
    quota.close();
    rmSync(folder, { recursive: true, force: true });
  }
}, 15_000);

test('defaults and LAN routes keep separate Mac and QR addresses', () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-config-'));
  try {
    const settings = new TransportSettings(folder);
    expect(settings.resolve()).toMatchObject({ kind: 'official', connectRelay: DEFAULT_RELAY, pairRelay: DEFAULT_RELAY });
    expect(new TransportSettings(folder, 'wss://vps.example.com/').resolve()).toMatchObject({
      kind: 'vps', connectRelay: 'wss://vps.example.com', pairRelay: 'wss://vps.example.com',
    });
    expect(settings.resolve({ v: 1, mode: 'lan', lanHost: '192.168.0.8', lanPort: 18787 })).toMatchObject({
      connectRelay: 'ws://127.0.0.1:18787', pairRelay: 'ws://192.168.0.8:18787',
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test.skipIf(!lanHosts().length)('confirms a mode switch, revokes old authorization and replaces the phone record on rebind', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-switch-'));
  const relay = startRelay({ port: 0 });
  const free = startRelay({ port: 0 });
  const port = free.port;
  await free.stop(true);
  const official = `ws://127.0.0.1:${relay.port}`;
  const { bridge, disk, connected } = bridgeFixture(folder, new TransportSettings(folder, undefined, official));
  const otherFolder = join(folder, 'second-mac');
  const second = bridgeFixture(otherFolder, new TransportSettings(otherFolder, undefined, official));
  const { phone, state, online } = phoneFixture();
  try {
    bridge.start();
    await until(connected, 'KEY-free official connection did not open');
    const first = await bridge.createPairing();
    await phone.bind(first.uri, 'Original phone');
    await until(online, 'Phone did not connect to KEY-free relay');
    expect(state().snapshot?.transport?.quota).toBeUndefined();
    const original = disk.current.pairedMobiles[0]!.mobileId;
    const draft = { mode: 'lan' as const, lanHost: lanHosts()[0], lanPort: port };
    expect(await bridge.configureTransport(draft)).toEqual({ confirm: true });
    expect(bridge.status().transport.mode).toBe('official');
    expect(disk.current.pairedMobiles[0]?.mobileId).toBe(original);

    expect(await bridge.configureTransport({ ...draft, confirmed: true })).toMatchObject({ switched: true });
    await until(() => state().transportFailure === 'rebind', 'Phone did not get the authenticated rebind notice');
    expect(state().macs[0]?.relay).toBe(official);
    expect(disk.current.pairedMobiles).toHaveLength(0);
    await until(connected, 'Mac did not connect to embedded LAN relay');
    const next = await bridge.createPairing();
    const lan = `ws://${draft.lanHost}:${port}`;
    expect(parsePairUri(next.uri)).toMatchObject({ relay: lan, macId: disk.current.macId });
    await phone.bind(next.uri, 'Rebound phone');
    await until(online, 'Phone did not connect to LAN relay after rebind');
    expect(state().macs.map(mac => mac.relay)).toEqual([lan]);
    expect(disk.current.pairedMobiles[0]?.mobileId).not.toBe(original);
    expect(state().snapshot?.transport?.kind).toBe('lan');

    second.bridge.start();
    await until(second.connected, 'Second Mac did not connect');
    const other = await second.bridge.createPairing();
    await phone.bind(other.uri, 'Other Mac phone');
    await until(online, 'Second Mac did not bind');
    expect(state().macs.map(mac => mac.relay)).toEqual([lan, official]);
    await phone.select(disk.current.macId);
    await until(online, 'Original Mac could not be selected');
    expect(state().snapshot?.transport?.kind).toBe('lan');

    const spare = startRelay({ port: 0 });
    const nextPort = spare.port;
    await spare.stop(true);
    expect(await bridge.configureTransport({ ...draft, lanPort: nextPort })).toEqual({ confirm: true });
    await bridge.configureTransport({ ...draft, lanPort: nextPort, confirmed: true });
    await until(() => state().transportFailure === 'rebind', 'Stopping the old LAN listener lost the rebind notice');
  } finally {
    phone.dispose();
    bridge.stop();
    second.bridge.stop();
    await relay.stop(true);
    rmSync(folder, { recursive: true, force: true });
  }
});
