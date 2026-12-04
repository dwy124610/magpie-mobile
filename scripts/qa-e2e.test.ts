import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decrypt } from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { onRequest } from '../packages/plugin/src/hooks';
import { IdentityStore } from '../packages/plugin/src/identity';
import { startRelay } from '../packages/relay/src/server';
import { fixtureHost } from './qa-fixture';

async function awaitState(check: () => boolean, reason: string) {
  const deadline = Date.now() + 3_000;
  while (!check() && Date.now() < deadline) await Bun.sleep(20);
  if (!check()) throw new Error(reason);
}

test('actual client and plugin synchronize writes, traces and Mac switching over the relay', async () => {
  const relayServer = startRelay({ port: 0 });
  const relay = `ws://127.0.0.1:${relayServer.port}`;
  const temporary = mkdtempSync(join(tmpdir(), 'magpie-companion-test-'));
  const vault = new Map<string, string>();
  let nativeDelay = false;
  const phone = new Companion({
    async get(key) { return vault.get(key) ?? null; },
    async set(key, value) { vault.set(key, value); },
    async remove(key) { vault.delete(key); },
  }, undefined, async (...args) => {
    if (nativeDelay) await Bun.sleep(45);
    return decrypt(...args);
  });
  const pairStation = (name: string) => {
    const disk = new IdentityStore(join(temporary, name));
    const mac = { macId: disk.current.macId, hostname: name, magpieVersion: 'fixture', gatewayPort: 3425 };
    const host = fixtureHost(mac);
    let samples = 0;
    const bridge = new MobileBridge(relay, mac, disk, { ...host, traces: () => { samples++; return host.traces(); } });
    bridge.start();
    return { disk, mac, host, bridge, samples: () => samples };
  };
  const first = pairStation('QA-primary');
  const other = pairStation('QA-mock');
  const state = () => phone.store.getState();
  try {
    expect(onRequest()).toBeUndefined();
    await phone.load();
    await awaitState(() => first.bridge.status().connected && other.bridge.status().connected, 'Mac sockets did not connect');
    await phone.bind((await first.bridge.createPairing()).uri, 'QA Phone');
    await awaitState(() => state().status === 'online', 'First Mac is not online');
    expect(state().snapshot?.macInfo.macId).toBe(first.mac.macId);
    const unchangedQuotas = state().snapshot!.quotas;
    await phone.run('agent.setEffort', { agentId: 'fixture-agent', effort: 'high' });
    expect(state().snapshot?.quotas).toBe(unchangedQuotas);
    expect(state().snapshot?.agents[0]?.effort).toBe('high');
    await first.host.execute({ method: 'agent.setEffort', params: { agentId: 'fixture-agent', effort: 'low' } });
    await awaitState(() => state().snapshot?.agents[0]?.effort === 'low', 'Mac change was not pushed');
    phone.setLive(true);
    await awaitState(() => Boolean(state().traces.items.length), 'Trace subscription did not receive a batch');
    expect(state().traces.items[0]?.contextWindow?.cachedTokens).toBe(4_800);
    const unchangedTraces = state().traces;
    const sampleCount = first.samples();
    await awaitState(() => first.samples() > sampleCount, 'Trace poll did not continue');
    expect(state().traces).toBe(unchangedTraces);
    phone.setLive(false);
    await phone.run('state.getNow', {}); // Barrier after the unsubscribe on the same encrypted channel.
    const stoppedAt = first.samples();
    await Bun.sleep(600);
    expect(first.samples()).toBe(stoppedAt);
    await phone.run('quota.spendReset', { accountPin: 'fixture-primary', window: '5h' });
    expect(state().snapshot?.quotas[0]?.resets?.fiveHour).toBe(1);
    expect((await phone.run('account.test', { accountPin: 'fixture-primary' })).latencyMs).toBe(132);
    await phone.bind((await other.bridge.createPairing()).uri, 'QA Phone');
    await awaitState(() => state().status === 'online' && state().snapshot?.macInfo.macId === other.mac.macId, 'Mock Mac was not selected');
    await phone.rename(other.mac.macId, 'Home Mac');
    expect(state().macs.find((row) => row.macId === other.mac.macId)?.alias).toBe('Home Mac');
    await phone.select(first.mac.macId);
    await awaitState(() => state().status === 'online' && state().snapshot?.macInfo.macId === first.mac.macId, 'First Mac did not reconnect');
    expect(state().snapshot?.agents[0]?.effort).toBe('low');
    const originalMobileId = first.disk.current.pairedMobiles[0]!.mobileId;
    nativeDelay = true;
    await phone.unbind();
    expect(first.disk.current.pairedMobiles).toHaveLength(0);
    await awaitState(() => state().status === 'online' && state().activeMacId === other.mac.macId, 'Did not return to remaining Mac');
    await phone.bind((await first.bridge.createPairing()).uri, 'QA Phone');
    await awaitState(() => state().status === 'online' && state().activeMacId === first.mac.macId, 'First Mac could not be rebound');
    expect(first.disk.current.pairedMobiles).toHaveLength(1);
    const reboundMobileId = first.disk.current.pairedMobiles[0]!.mobileId;
    expect(reboundMobileId).not.toBe(originalMobileId);
    await first.bridge.unbind(reboundMobileId);
    await awaitState(() => state().status === 'online' && state().activeMacId === other.mac.macId && state().macs.length === 1, 'Rebound record was not removed');
    await other.bridge.unbind(other.disk.current.pairedMobiles[0]!.mobileId);
    await awaitState(() => state().macs.length === 0, 'Mac-initiated revocation did not remove mobile record');
    expect(state().snapshot).toBeNull();
  } finally {
    phone.dispose();
    first.bridge.stop();
    other.bridge.stop();
    await relayServer.stop(true);
    rmSync(temporary, { recursive: true, force: true });
  }
}, 20_000);

test('the configured WSS bridge uses CONNECT without rewriting the relay URL', async () => {
  let request = '';
  const tunnel = Bun.listen({
    hostname: '127.0.0.1', port: 0,
    socket: {
      data(socket, bytes) {
        request += bytes.toString();
        if (request.includes('\r\n\r\n')) socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
      },
    },
  });
  const temporary = mkdtempSync(join(tmpdir(), 'magpie-relay-proxy-test-'));
  const disk = new IdentityStore(temporary);
  const mac = { macId: disk.current.macId, hostname: 'QA-proxy', magpieVersion: 'fixture', gatewayPort: 3425 };
  const relay = 'wss://relay.invalid';
  const bridge = new MobileBridge(relay, mac, disk, fixtureHost(mac), `http://127.0.0.1:${tunnel.port}`);
  try {
    bridge.start();
    await awaitState(() => request.includes('\r\n\r\n'), 'Bun did not use the configured relay proxy');
    expect(request.split('\r\n')[0]).toBe('CONNECT relay.invalid:443 HTTP/1.1');
    expect(bridge.status().relay).toBe('relay.invalid');
    expect(bridge.status().connected).toBe(false); // A tunnel handshake is not relay authentication.
  } finally {
    bridge.stop();
    tunnel.stop(true);
    rmSync(temporary, { recursive: true, force: true });
  }
});
