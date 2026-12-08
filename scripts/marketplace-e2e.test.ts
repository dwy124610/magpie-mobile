import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Companion } from '../apps/mobile/src/companion';
import { createMarketplaceHost } from '../packages/plugin/src/host/marketplace';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { startRelay } from '../packages/relay/src/server';

const usage = { calls: 12, errors: 2, input: 8, output: 6, cache_read: 3, cache_write: 1, unpriced: 1, cost: 0.25 };

test('a paired marketplace phone receives aggregate usage and cannot query or change host settings', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'magpie-marketplace-'));
  const disk = new IdentityStore(folder);
  const relay = startRelay({ port: 0 });
  const calls: string[] = [];
  const gateway = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.pathname}`);
    if (request.method !== 'GET' || url.pathname !== '/v1/magpie/usage') return new Response(null, { status: 404 });
    return Response.json({ ...usage, period: url.searchParams.get('period'), bucket: 'day',
      series: [{ ...usage, time: '2026-12-08T00:00:00+08:00' }],
      models: [{ id: 'private-model' }], sessions: [{ id: 'private-session' }], accounts: [{ user: 'private-account' }] });
  } });
  const bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`,
    { macId: disk.current.macId, hostname: 'Usage QA', magpieVersion: 'fixture', gatewayPort: gateway.port! }, disk,
    createMarketplaceHost(gateway.url.origin), undefined, undefined, undefined,
    async () => ({ available: true, at: 1_798_000_000_000, total: 248, anomalies: 3 }));
  const vault = new Map<string, string>();
  const phone = new Companion({
    async get(key) { return vault.get(key) ?? null; },
    async set(key, value) { vault.set(key, value); },
    async remove(key) { vault.delete(key); },
  });
  try {
    bridge.start();
    const deadline = Date.now() + 3500;
    while (!bridge.status().connected && Date.now() < deadline) await Bun.sleep(20);
    expect(bridge.status().connected).toBe(true);
    expect(calls).toEqual([]);
    await phone.load();
    await phone.bind((await bridge.createPairing()).uri, 'Usage phone');
    while (!phone.store.getState().snapshot && Date.now() < deadline) await Bun.sleep(20);
    const snapshot = phone.store.getState().snapshot;
    expect(snapshot).toMatchObject({ usageOnly: true, providers: [], quotas: [], recentSessions: [], agents: [],
      usage: { today: { calls: 12, inputTokens: 12, byModel: [], byAgent: [], costComplete: false },
        '7d': { dailyBars: [{ date: '2026-12-08', calls: 12 }] } } });
    expect(JSON.stringify(snapshot)).not.toContain('private-');
    expect((await phone.run('modelTrace.summary', {})).modelTraceSummary)
      .toEqual({ available: true, at: 1_798_000_000_000, total: 248, anomalies: 3 });
    await expect(phone.run('modelTrace.request', { op: 'start' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(phone.run('modelTrace.pushStatus', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(phone.run('quota.refresh', { providerId: 'fixture' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(phone.run('agent.setModel', { agentId: 'codex', model: '' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(phone.run('trace.subscribe', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(calls).toEqual(Array(3).fill('GET /v1/magpie/usage'));
    await phone.unbind();
    expect(bridge.status().devices).toEqual([]);
  } finally {
    phone.dispose(); bridge.stop();
    await gateway.stop(true); await relay.stop(true);
    await rm(folder, { recursive: true, force: true });
  }
});
