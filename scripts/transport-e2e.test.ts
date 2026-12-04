import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPairUri, parsePairUri } from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { macRelayLabel } from '../apps/mobile/src/transport';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { TransportManager } from '../packages/plugin/src/transport';
import { QuotaStore } from '../packages/relay/src/quota';
import { startRelay } from '../packages/relay/src/server';
import { fixtureHost } from './qa-fixture';

async function until(check: () => boolean, reason: string) {
  const end = Date.now() + 4_000;
  while (!check() && Date.now() < end) await Bun.sleep(15);
  if (!check()) throw new Error(reason);
}
const memoryVault = () => {
  const data = new Map<string, string>();
  return { data, async get(key: string) { return data.get(key) ?? null; },
    async set(key: string, value: string) { data.set(key, value); }, async remove(key: string) { data.delete(key); } };
};

test('TC-T05 LAN to official drains the encrypted rebind notice before stopping the local relay', async () => {
  const server = startRelay({ port: 0 });
  const origin = `ws://127.0.0.1:${server.port}`;
  const reservation = startRelay({ port: 0 });
  const lanPort = reservation.port!;
  await reservation.stop(true);
  const folder = mkdtempSync(join(tmpdir(), 'magpie-lan-switch-flow-'));
  const disk = new IdentityStore(folder);
  const transport = new TransportManager(folder, { officialOrigin: origin, lanHosts: () => ['192.168.20.4'] });
  transport.commit(await transport.prepare(transport.draft({ mode: 'lan', lanHost: '192.168.20.4', lanPort })))();
  const mac = { macId: disk.current.macId, hostname: 'Local LAN switch fixture', magpieVersion: 'fixture', gatewayPort: 3425 };
  const bridge = new MobileBridge(origin, mac, disk, fixtureHost(mac), undefined, transport);
  const phone = new Companion(memoryVault(), undefined, undefined, { officialOrigin: origin });
  const state = () => phone.store.getState();
  try {
    bridge.start();
    await until(() => bridge.status().connected, 'Local LAN relay did not authenticate');
    const advertised = parsePairUri((await bridge.createPairing()).uri);
    expect(advertised.relay).toBe(`ws://192.168.20.4:${lanPort}`);
    // Exercise the real embedded relay over loopback; physical same-Wi-Fi reachability remains untested here.
    const localRelay = transport.address.connectRelay;
    await phone.bind(createPairUri({ ...advertised, relay: localRelay }), 'Local LAN phone');
    await until(() => state().status === 'online', 'Local LAN phone did not synchronize');
    await bridge.saveTransport({ mode: 'official', lanPort, confirmed: true });
    await until(() => state().connectionIssue === 'rebind_required', 'Stopping the LAN relay dropped the rebind notice');
    await until(() => bridge.status().connected, 'Official relay did not authenticate after the switch');
    expect(state().error).toContain('Mac 已更换连接方式');
    expect(state().macs).toHaveLength(1);
    expect(state().macs[0]?.relay).toBe(localRelay);
    expect(disk.current.pairedMobiles).toHaveLength(0);
    // Graceful switching also releases the previous listener immediately.
    const reused = startRelay({ port: lanPort });
    await reused.stop(true);
  } finally { phone.dispose(); bridge.stop(); await server.stop(true); rmSync(folder, { recursive: true, force: true }); }
}, 15_000);

test('TC-T01 official opt-out stays unmetered; TC-T05 switch confirms, clears authorizations and re-pairs the same Mac', async () => {
  const server = startRelay({ port: 0 });
  const origin = `ws://127.0.0.1:${server.port}`;
  const folder = mkdtempSync(join(tmpdir(), 'magpie-transport-flow-'));
  const disk = new IdentityStore(folder);
  const transport = new TransportManager(folder, { officialOrigin: origin, lanHosts: () => ['192.168.20.4'] });
  const mac = { macId: disk.current.macId, hostname: 'Transport fixture', magpieVersion: 'fixture', gatewayPort: 3425 };
  const bridge = new MobileBridge(origin, mac, disk, fixtureHost(mac), undefined, transport);
  const vault = memoryVault();
  const phone = new Companion(vault, undefined, undefined, { officialOrigin: origin });
  const state = () => phone.store.getState();
  const originalIdentity = { macId: disk.current.macId, signingKey: disk.current.signingKey, exchangeKey: disk.current.exchangeKey };
  try {
    bridge.start();
    await until(() => bridge.status().connected, 'Default official relay did not authenticate');
    await phone.bind((await bridge.createPairing()).uri, 'Transport phone');
    await until(() => state().status === 'online', 'Unmetered pairing did not complete');
    expect(bridge.status().transport.mode).toBe('official');
    expect(bridge.status().transport.quota).toBeUndefined();
    expect(state().snapshot?.transport?.quota).toBeUndefined();
    await phone.run('agent.setEffort', { agentId: 'fixture-agent', effort: 'high' });
    expect(state().snapshot?.agents[0]?.effort).toBe('high');
    const originalDevice = disk.current.pairedMobiles[0]!.mobileId;
    await bridge.saveTransport({ mode: 'official', lanPort: 18787 });
    expect(state().status).toBe('online');
    const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
    const port = reservation.port!;
    await reservation.stop(true);
    const settings = { mode: 'lan', lanHost: '192.168.20.4', lanPort: port };
    await expect(bridge.saveTransport(settings)).rejects.toThrow('重新扫描');
    expect(bridge.status().transport.mode).toBe('official');
    expect(disk.current.pairedMobiles[0]!.mobileId).toBe(originalDevice);
    await bridge.saveTransport({ ...settings, confirmed: true });
    await until(() => state().connectionIssue === 'rebind_required', 'Phone did not retain the encrypted rebind notice');
    await until(() => bridge.status().connected, 'Embedded LAN relay did not start');
    expect(disk.current.pairedMobiles).toHaveLength(0);
    expect(state().macs[0]?.relay).toBe(origin);
    const lanPair = parsePairUri((await bridge.createPairing()).uri);
    expect(lanPair.relay).toBe(`ws://192.168.20.4:${port}`);
    expect(transport.address.connectRelay).toBe(`ws://127.0.0.1:${port}`);
    // No physical LAN is claimed here: the embedded server and advertised URI are verified locally.
    await bridge.saveTransport({ mode: 'official', lanPort: port });
    await until(() => bridge.status().connected, 'Official relay did not reconnect');
    await phone.bind((await bridge.createPairing()).uri, 'Transport phone');
    await until(() => state().status === 'online', 'Same Mac could not be rebound');
    expect(state().macs).toHaveLength(1);
    expect(disk.current.pairedMobiles[0]!.mobileId).not.toBe(originalDevice);
    expect({ macId: disk.current.macId, signingKey: disk.current.signingKey, exchangeKey: disk.current.exchangeKey }).toEqual(originalIdentity);
    expect(macRelayLabel(state().macs[0]!.relay, { online: true, transport: state().snapshot!.transport }, origin)).toBe('官方 · 已连接');
  } finally { phone.dispose(); bridge.stop(); await server.stop(true); rmSync(folder, { recursive: true, force: true }); }
}, 15_000);

test('TC-T02 official KEY lifecycle: encrypted traffic exhausts quota and replacing the KEY preserves mobile credentials', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-official-key-flow-'));
  const quota = new QuotaStore(join(folder, 'quota.sqlite'));
  const first = quota.create(128 * 1024, 'local-lifecycle-test');
  const second = quota.create(8 * 1024 ** 2, 'local-replacement-test');
  const server = startRelay({ port: 0, quota });
  const origin = `ws://127.0.0.1:${server.port}`;
  const disk = new IdentityStore(folder);
  const transport = new TransportManager(folder, { officialOrigin: origin });
  const mac = { macId: disk.current.macId, hostname: 'Official quota fixture', magpieVersion: 'fixture', gatewayPort: 3425 };
  const bridge = new MobileBridge(origin, mac, disk, fixtureHost(mac), undefined, transport);
  const vault = memoryVault();
  const phone = new Companion(vault, undefined, undefined, { officialOrigin: origin });
  const state = () => phone.store.getState();
  try {
    bridge.start();
    await until(() => bridge.status().issue.includes('需要 KEY'), 'KEY requirement was not shown');
    expect(bridge.status().connected).toBe(false);
    await bridge.saveTransport({ mode: 'official', officialKey: first.key, lanPort: 18787 });
    await until(() => bridge.status().connected, 'Valid KEY did not unlock pairing');
    const pair = await bridge.createPairing();
    expect(pair.uri).not.toContain(first.key);
    await phone.bind(pair.uri, 'Quota phone');
    await until(() => state().status === 'online', 'KEY pairing did not synchronize');
    expect(bridge.status().transport.quota?.quotaBytes).toBe(first.record.quotaBytes);
    expect(state().snapshot?.transport?.kind).toBe('official');
    expect(state().snapshot?.transport?.quota?.quotaBytes).toBe(first.record.quotaBytes);
    const originalDevice = disk.current.pairedMobiles[0]!.mobileId;
    const savedVault = new Map(vault.data);
    expect(quota.get(first.record.keyId)!.usedBytes).toBeGreaterThan(0);
    for (let n = 0; n < 20 && state().status === 'online'; n++) {
      await phone.run('state.getNow', {}).catch(() => {});
    }
    await until(() => state().connectionIssue === 'quota_exceeded', 'Quota exhaustion was not preserved on the phone');
    await until(() => bridge.status().issue.includes('流量已用尽'), 'Mac did not show exhausted quota');
    expect(quota.get(first.record.keyId)!.status).toBe('exhausted');
    expect(quota.get(first.record.keyId)!.usedBytes).toBeGreaterThanOrEqual(first.record.quotaBytes);
    expect(state().error).toContain('流量已用尽');
    expect(state().macs[0]?.relay).toBe(origin);
    const result = await bridge.saveTransport({ mode: 'official', officialKey: second.key, lanPort: 18787 });
    expect(result.rebindRequired).toBe(false);
    expect(disk.current.pairedMobiles[0]!.mobileId).toBe(originalDevice);
    await until(() => bridge.status().connected, 'Replacement KEY did not authenticate');
    phone.reconnect();
    await until(() => state().status === 'online', 'Original mobile credentials did not reconnect');
    expect(state().connectionIssue).toBeNull();
    expect(state().snapshot?.transport?.quota?.quotaBytes).toBe(second.record.quotaBytes);
    expect(vault.data).toEqual(savedVault);
    expect(statSync(transport.path).mode & 0o777).toBe(0o600);
    const exposed = JSON.stringify({ status: bridge.status(), vault: [...vault.data], uri: pair.uri });
    expect(exposed).not.toContain(first.key);
    expect(exposed).not.toContain(second.key);
    expect(readFileSync(quota.path).includes(Buffer.from(first.key))).toBe(false);
  } finally { phone.dispose(); bridge.stop(); await server.stop(true); quota.close(); rmSync(folder, { recursive: true, force: true }); }
}, 20_000);
