import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Companion } from '../apps/mobile/src/companion';
import { serveBindingPage } from '../packages/plugin/src/page';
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
  let page: ReturnType<typeof serveBindingPage> | undefined;
  const makePhone = () => {
    const storage = new Map<string, string>();
    return new Companion({ async get(key) { return storage.get(key) ?? null; }, async set(key, value) { storage.set(key, value); },
      async remove(key) { storage.delete(key); } });
  };
  const a = makePhone(), b = makePhone();
  try {
    const { createMarketplaceHost } = await import('../packages/plugin/src/host/marketplace');
    const mac = { macId: disk.current.macId, hostname: 'Subscription QA', magpieVersion: 'fixture', gatewayPort: gateway.port! };
    const host = createMarketplaceHost(gateway.url.origin);
    bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`, mac, disk, host, undefined,
      createSubscriptionReader(gateway.url.origin, disk.current.exchangeKey));
    bridge.start();
    const reservation = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const pagePort = reservation.port!;
    await reservation.stop(true);
    page = serveBindingPage(pagePort, bridge, 'qa-subscription-page-key');
    const grant = (mobileId: string, shared: boolean, authorized = true) => fetch(`http://127.0.0.1:${pagePort}/api/device/subscriptions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { 'X-Magpie-Bridge': 'qa-subscription-page-key' } : {}) },
      body: JSON.stringify({ mobileId, shared, notifications: false }),
    });
    await eventually(() => bridge!.status().connected);
    await a.bind((await bridge.createPairing()).uri, 'Allowed');
    await b.bind((await bridge.createPairing()).uri, 'Denied');
    await eventually(() => a.store.getState().subscriptionAccess && b.store.getState().subscriptionAccess);
    expect(a.store.getState().subscriptionAccess?.shared).toBe(false);
    expect(observed.some(path => path.startsWith('/v1/magpie/quotas'))).toBe(false);
    const allowed = disk.current.pairedMobiles.find(device => device.deviceName === 'Allowed')!;
    expect((await grant(allowed.mobileId, true, false)).status).toBe(403);
    expect((await grant(allowed.mobileId, true)).status).toBe(200);
    await eventually(() => a.store.getState().subscriptions);
    const result = a.store.getState().subscriptions!;
    expect(result.groups[0]?.accounts[0]?.windows).toMatchObject([{ kind: '5h', left: 0, history: [{ left: 34 }] }, { kind: 'week', left: 79 }]);
    expect(JSON.stringify(result)).not.toContain('example.test');
    expect(new IdentityStore(folder).current.pairedMobiles.find(device => device.mobileId === allowed.mobileId)?.shareSubscriptions).toBe(true);
    expect(b.store.getState().subscriptionAccess?.shared).toBe(false);
    await expect(b.run('subscriptions.read', {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(a.run('subscriptions.pushTicket', { tokenHash: 'a'.repeat(43) })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await grant(allowed.mobileId, false)).status).toBe(200);
    await eventually(() => !a.store.getState().subscriptionAccess?.shared);
    expect(a.store.getState().subscriptions).toBeUndefined();
    a.reconnect();
    await eventually(() => a.store.getState().subscriptionAccess?.shared === false);
    await a.unbind();
    expect(disk.current.pairedMobiles.map(device => device.deviceName)).toEqual(['Denied']);
    expect(observed.filter((path): boolean => path === currentPath || path === historyPath).sort()).toEqual([historyPath, currentPath].sort());
  } finally {
    a.dispose(); b.dispose(); bridge?.stop();
    await page?.stop(true); await relay.stop(true); await gateway.stop(true);
    await rm(folder, { recursive: true, force: true });
  }
}, 20_000);
