import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botFixture, FIXTURE_BACKUP } from './bot-fixture';
import { Companion } from '../apps/mobile/src/companion';
import { createSubscriptionReader } from '../packages/plugin/src/host/subscriptions';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { startRelay } from '../packages/relay/src/server';

const currentPath = '/v1/magpie/quotas?kept=1';
const historyPath = '/v1/magpie/quotas/history?days=7';
const date = (offset: number) => new Date(Date.now() + offset).toISOString();
const eventually = async (ready: () => unknown) => {
  for (let tries = 0; tries < 140; tries++) {
    if (ready()) return;
    await Bun.sleep(25);
  }
  throw new Error('The paired client did not receive the expected state');
};

test('reads the public quota contract and enforces a durable grant for each paired device', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'magpie-subscription-test-'));
  const disk = new IdentityStore(folder);
  const relay = startRelay({ port: 0 });
  const observed: string[] = [];
  const gateway = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname + url.search;
    observed.push(path);
    if (request.headers.has('authorization') || request.method !== 'GET') return new Response(null, { status: 400 });
    if (path === currentPath) return Response.json({ data: [{ provider: 'codex', user: 'Private@example.test', plan: 'plus', kind: 'subscription',
      readAt: date(-1000), windows: [{ name: '5 hours', remaining: 0, resetsAt: date(60_000) }, { name: '7 days', used: 21, resetsAt: date(86_400_000) }] }] });
    if (path === historyPath) return Response.json({ data: [{ provider: 'codex', user: 'private@example.test', lines: [
      { name: '5h', points: [{ at: date(-90_000), left: 34, resetsAt: date(60_000) }] },
    ] }] });
    if (url.pathname === '/v1/magpie/usage') return Response.json({ period: url.searchParams.get('period'), bucket: 'day', series: [],
      calls: 0, errors: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, unpriced: 0, cost: 0 });
    return new Response(null, { status: 404 });
  } });
  let bridge: MobileBridge | undefined;
  const makePhone = () => {
    const storage = new Map<string, string>();
    return new Companion({ async get(key) { return storage.get(key) ?? null; }, async set(key, value) { storage.set(key, value); },
      async remove(key) { storage.delete(key); } });
  };
  const a = makePhone(), b = makePhone();
  try {
    const mac = { macId: disk.current.macId, hostname: 'Subscription QA', magpieVersion: 'fixture', gatewayPort: gateway.port! };
    const fixture = botFixture({ mac });
    const host = fixture.host;
    bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`, mac, disk, host, undefined, undefined,
      createSubscriptionReader(gateway.url.origin, disk.current.exchangeKey));
    bridge.start();
    await eventually(() => bridge!.status().connected);
    await a.bind((await bridge.createPairing()).uri, 'Allowed');
    await b.bind((await bridge.createPairing()).uri, 'Denied');
    await eventually(() => a.store.getState().subscriptionAccess && b.store.getState().subscriptionAccess);
    expect(a.store.getState().subscriptionAccess?.shared).toBe(false);
    expect(a.store.getState().snapshot?.providers.length).toBeGreaterThan(0);
    expect(a.store.getState().snapshot?.quotas.length).toBeGreaterThan(0);
    expect((await a.run('bot.getState', {})).botState).toBeDefined();
    expect(observed.some(path => path.startsWith('/v1/magpie/quotas'))).toBe(false);
    const allowed = disk.current.pairedMobiles.find(device => device.deviceName === 'Allowed')!;
    await bridge.setSubscriptionAccess(allowed.mobileId, true, false);
    await eventually(() => a.store.getState().subscriptions);
    const result = a.store.getState().subscriptions!;
    expect(result.groups[0]?.accounts[0]?.windows).toMatchObject([{ kind: '5h', left: 0, history: [{ left: 34 }] }, { kind: 'week', left: 79 }]);
    expect(JSON.stringify(result)).not.toContain('example.test');
    expect(new IdentityStore(folder).current.pairedMobiles.find(device => device.mobileId === allowed.mobileId)?.shareSubscriptions).toBe(true);
    expect(b.store.getState().subscriptionAccess?.shared).toBe(false);
    const accountPin = a.store.getState().snapshot!.quotas[0]!.accountPin;
    await a.run('account.update', { accountPin, alias: 'fixture alias' });
    await a.run('agent.setModel', { agentId: 'opencode', model: FIXTURE_BACKUP });
    await a.run('group.update', { groupId: 'qa-broken', strategy: 'order', rules: [], members: [] });
    expect(fixture.actions.map(action => action.method)).toEqual(['account.update', 'agent.setModel', 'group.update']);
    expect(fixture.state.agents[0]?.currentModel).toBe(FIXTURE_BACKUP);
    expect(fixture.state.routingGroups[0]?.strategy).toBe('order');
    await expect(b.run('subscriptions.read', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(a.run('subscriptions.pushTicket', { tokenHash: 'a'.repeat(43) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await bridge.setSubscriptionAccess(allowed.mobileId, false, false);
    await eventually(() => !a.store.getState().subscriptionAccess?.shared);
    expect(a.store.getState().subscriptions).toBeUndefined();
    a.reconnect();
    await eventually(() => a.store.getState().subscriptionAccess?.shared === false);
    await a.unbind();
    expect(disk.current.pairedMobiles.map(device => device.deviceName)).toEqual(['Denied']);
    expect(observed.filter((path): boolean => path === currentPath || path === historyPath).sort()).toEqual([historyPath, currentPath].sort());
  } finally {
    a.dispose(); b.dispose(); bridge?.stop();
    await relay.stop(true); await gateway.stop(true);
    await rm(folder, { recursive: true, force: true });
  }
}, 20_000);
