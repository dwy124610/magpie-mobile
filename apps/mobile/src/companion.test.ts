/// <reference types="bun" />
import { expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import {
  channelHelloSchema, createPairUri, decrypt, deriveSessionKey, encrypt, envelopeSchema, mobileAuthSchema,
  pairClaimSchema, pairProof, parsePairUri, randomId, randomSecret, relayClaimToken, rpcCallSchema, webRandom, xPublicKey,
} from '@magpie-mobile/protocol';
import type { LiveRouteTraceItem, MagpieStateSnapshot, PairClaim, UsageAggregateBucket } from '@magpie-mobile/protocol';
import { Companion } from './companion';
import type { Vault } from './companion';

class MemoryVault implements Vault {
  readonly values = new Map<string, string>();
  async get(key: string) { return this.values.get(key) ?? null; }
  async set(key: string, value: string) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

type Mac = {
  macId: string; hostname: string; key: string; otp: string; accessToken: string; claim?: PairClaim;
  welcome?: MagpieStateSnapshot;
  peer?: { socket: ServerWebSocket<Mac>; key: Uint8Array; channel: string; sent: number; received: number };
  probe?: 'silent' | 'old';
  missingRoom?: number;
  calls: string[];
};

const instant = '2026-12-03T12:00:00Z';
const blank: UsageAggregateBucket = { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, byModel: [], byAgent: [] };
function snapshot(mac: Mac, revision = 1): MagpieStateSnapshot {
  return {
    schemaVersion: 1, revision, capturedAt: instant, macInfo: { macId: mac.macId, hostname: mac.hostname, magpieVersion: '1.0', gatewayPort: 10101 },
    agents: [], profiles: [], recentSessions: [], seatHealth: [], quotas: [], providers: [], routingGroups: [], groupTemplates: [], providerPresets: [],
    usage: { today: blank, '7d': { ...blank, dailyBars: [] }, '30d': { ...blank, dailyBars: [] } },
  };
}

function control(mac: Mac, packet: object) {
  mac.peer!.socket.send(JSON.stringify(packet));
}

function push(mac: Mac, body: object, override?: { seq: number; channel?: string; key?: Uint8Array }) {
  const peer = mac.peer!;
  const seq = override?.seq ?? ++peer.sent;
  control(mac, encrypt(override?.key ?? peer.key, mac.macId, mac.claim!.mobileId, { ...body, seq, channel: override?.channel ?? peer.channel }));
}

function fixture() {
  const makeMac = (hostname: string): Mac => ({ macId: randomId(), hostname, key: randomSecret(), otp: randomSecret(), accessToken: randomSecret(), calls: [] });
  const a = makeMac('工作台');
  const b = makeMac('便携 Mac');
  const macs = [a, b];
  let upgrades = 0;
  const server = Bun.serve<Mac>({
    hostname: '127.0.0.1', port: 0,
    async fetch(request, service) {
      const path = new URL(request.url).pathname;
      if (path === '/pair/claim' && request.method === 'POST') {
        const parsed = pairClaimSchema.safeParse(await request.json());
        if (!parsed.success) return new Response(null, { status: 400 });
        const claim = parsed.data;
        const mac = macs.find(({ macId }) => macId === claim.macId);
        if (!mac || claim.otp !== relayClaimToken(mac.otp) || claim.proof !== pairProof(mac.otp, mac.macId, claim)) {
          return new Response(null, { status: 403 });
        }
        mac.claim = claim;
        const key = deriveSessionKey(mac.key, claim.mobilePubKey, mac.macId, claim.mobileId);
        return Response.json({ accepted: true, encryptedWelcome: encrypt(key, mac.macId, claim.mobileId, {
          accessToken: mac.accessToken, snapshot: mac.welcome ?? snapshot(mac),
        }) });
      }
      const mac = macs.find(({ macId }) => path === `/ws/mobile/${macId}`);
      if (mac && service.upgrade(request, { data: mac })) { upgrades++; return; }
      return new Response(null, { status: 404 });
    },
    websocket: {
      message(socket, wire) {
        const mac = socket.data;
        const claim = mac.claim;
        if (!claim || typeof wire !== 'string') return socket.close();
        const frame: unknown = JSON.parse(wire);
        const peer = mac.peer;
        if (!peer || peer.socket !== socket) {
          if (mac.missingRoom) {
            mac.missingRoom--;
            return socket.close(1008, 'authentication required');
          }
          const auth = mobileAuthSchema.safeParse(frame);
          if (!auth.success || auth.data.mobileId !== claim.mobileId || auth.data.accessToken !== mac.accessToken) return socket.close();
          mac.peer = { socket, key: deriveSessionKey(mac.key, claim.mobilePubKey, mac.macId, claim.mobileId), channel: randomId(), sent: 0, received: 0 };
          control(mac, { type: 'relay.authenticated' });
          control(mac, { type: 'mac.presence', online: true });
          return;
        }
        const data = decrypt(peer.key, envelopeSchema.parse(frame), claim.mobileId, mac.macId);
        const hello = channelHelloSchema.safeParse(data);
        if (hello.success) {
          for (const [nonce, channel] of [[randomId(), randomId()], [hello.data.nonce, peer.channel]]) {
            control(mac, encrypt(peer.key, mac.macId, claim.mobileId, { kind: 'ready', nonce, channel }));
          }
          return;
        }
        const call = rpcCallSchema.safeParse(data);
        if (!call.success || call.data.channel !== peer.channel || call.data.seq !== peer.received + 1) return socket.close();
        peer.received = call.data.seq;
        const { id, method, params } = call.data;
        mac.calls.push(method);
        if (method === 'connection.probe') {
          if (mac.probe === 'silent') return;
          return push(mac, { kind: 'result', id, ...(mac.probe === 'old'
            ? { error: { code: 'BAD_REQUEST', message: 'unknown' } } : { result: { ok: true } }) });
        }
        if (method === 'profile.apply') return; // Hold a pending call for the disconnect test.
        if (method === 'device.unbindSelf' && (params as { mobileId?: string }).mobileId !== claim.mobileId) return socket.close();
        const result = method === 'state.getNow' ? { snapshot: snapshot(mac) } :
          method === 'account.test' ? { ok: false, errorText: mac.accessToken } : {};
        push(mac, { kind: 'result', id, result });
        if (method === 'device.unbindSelf') {
          control(mac, { type: 'device.revoked' });
          socket.close();
        }
      },
    },
  });
  const uri = (mac: Mac) => createPairUri({ v: 1, macId: mac.macId, name: 'QR 名称', relay: `ws://127.0.0.1:${server.port}`,
    otp: mac.otp, pub: xPublicKey(mac.key) });
  return { a, b, uri, upgrades: () => upgrades, stop: () => server.stop(true) };
}

async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error('Expected Companion state did not arrive');
}

const connected = (phone: Companion, mac: Mac) => waitFor(() => {
  const state = phone.store.getState();
  return state.status === 'online' && state.snapshot?.macInfo.macId === mac.macId;
});

test('backgrounding during key agreement prevents opening a stale socket', async () => {
  const { a, uri, upgrades, stop } = fixture();
  const phone = new Companion(new MemoryVault());
  const unsubscribe = phone.store.subscribe(({ status }) => {
    if (status === 'connecting') {
      unsubscribe();
      queueMicrotask(() => phone.setForeground(false));
    }
  });
  try {
    await phone.bind(uri(a), '手机');
    await waitFor(() => phone.store.getState().status === 'offline');
    phone.setForeground(true);
    await connected(phone, a);
    expect(upgrades()).toBe(1);
  } finally {
    unsubscribe();
    phone.dispose();
    await stop();
  }
});

test('persists two bindings and selected Mac, exposing only metadata in Zustand', async () => {
  const fixtureData = fixture();
  const { a, b, uri } = fixtureData;
  const vault = new MemoryVault();
  const randomSizes: number[] = [];
  const phone = new Companion(vault, (size) => { randomSizes.push(size); return webRandom(size); });
  const restored = new Companion(vault);
  const unsubscribe = phone.store.subscribe(({ activeMacId, snapshot: stateSnapshot, status }) => {
    if (stateSnapshot) expect([status, activeMacId]).toEqual(['online', stateSnapshot.macInfo.macId]);
  });
  try {
    await phone.load();
    expect(phone.store.getState()).toMatchObject({ loaded: true, status: 'idle', macs: [], activeMacId: null });
    await phone.bind(uri(a), '  测试手机  ');
    await connected(phone, a);
    expect(randomSizes).toEqual(expect.arrayContaining([12, 24, 32]));
    b.welcome = snapshot(a);
    await expect(phone.bind(uri(b), '测试手机')).rejects.toThrow('绑定失败');
    expect(vault.values.size).toBe(2);
    expect(phone.store.getState()).toMatchObject({ status: 'online', activeMacId: a.macId });
    b.welcome = undefined;
    b.otp = randomSecret();
    await phone.bind(uri(b), '测试手机');
    await connected(phone, b);
    expect(phone.store.getState().activeMacId).toBe(b.macId);
    await phone.rename(a.macId, ' 工作机 ');
    await phone.select(a.macId);
    await connected(phone, a);
    const metadata = [
      { macId: a.macId, hostname: a.hostname, relay: parsePairUri(uri(a)).relay, magpieVersion: '1.0', alias: '工作机' },
      { macId: b.macId, hostname: b.hostname, relay: parsePairUri(uri(b)).relay, magpieVersion: '1.0' },
    ];
    expect(phone.store.getState().macs).toEqual(metadata);
    expect(vault.values.size).toBe(3);
    const persisted = [...vault.values.values()].map((value) => JSON.parse(value));
    expect(persisted.find((value) => 'macIds' in value)).toEqual({ macIds: [a.macId, b.macId], activeMacId: a.macId });
    expect(persisted.filter((value) => 'privateKey' in value)).toHaveLength(2);
    for (const value of persisted) expect(value).not.toHaveProperty('snapshot');
    const state = JSON.stringify(phone.store.getState());
    for (const mac of [a, b]) {
      const record = persisted.find((value) => value.macId === mac.macId);
      expect(record.accessToken).toBe(mac.accessToken);
      expect(state).not.toContain(record.accessToken);
      expect(state).not.toContain(record.privateKey);
    }
    phone.dispose();
    await restored.load();
    await connected(restored, a);
    expect(restored.store.getState().macs).toEqual(metadata);
  } finally {
    unsubscribe();
    phone.dispose();
    restored.dispose();
    await fixtureData.stop();
  }
});

test('forgets an offline Mac locally and restores only the remaining binding', async () => {
  const { a, b, uri, stop } = fixture();
  const vault = new MemoryVault();
  const phone = new Companion(vault);
  const restored = new Companion(vault);
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    await phone.bind(uri(b), '手机');
    await connected(phone, b);
    phone.setForeground(false);
    await phone.forget(b.macId);
    expect(phone.store.getState()).toMatchObject({ status: 'offline', activeMacId: a.macId });
    expect(b.calls).not.toContain('device.unbindSelf');
    expect(vault.values.size).toBe(2);

    await restored.load();
    await connected(restored, a);
    expect(restored.store.getState().macs.map(mac => mac.macId)).toEqual([a.macId]);
    restored.setForeground(false);
    await restored.forget(a.macId);
    expect(restored.store.getState()).toMatchObject({ status: 'idle', activeMacId: null, macs: [] });
    expect(vault.values.size).toBe(1);
  } finally {
    phone.dispose();
    restored.dispose();
    await stop();
  }
});

test('requires authenticated unbind, rejects stale pending calls and selects the other Mac', async () => {
  const { a, b, uri, stop } = fixture();
  const vault = new MemoryVault();
  const phone = new Companion(vault);
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    await phone.bind(uri(b), '手机');
    await connected(phone, b);
    await phone.unbind();
    expect(b.calls.at(-1)).toBe('device.unbindSelf');
    await connected(phone, a);
    expect(vault.values.size).toBe(2);
    const pending = phone.run('profile.apply', { name: 'fixture' }).catch((error: Error) => error.message);
    await waitFor(() => a.calls.includes('profile.apply'));
    control(a, { type: 'device.revoked' });
    expect(await pending).toBe('Mac 会话已断开，请重试。');
    expect(phone.store.getState()).toMatchObject({ activeMacId: a.macId, status: 'offline', snapshot: null });
    expect(vault.values.size).toBe(2);
    phone.reconnect();
    await connected(phone, a);
    push(a, { kind: 'event', method: 'device.unbound', params: {} });
    control(a, { type: 'device.revoked' });
    await waitFor(() => phone.store.getState().status === 'idle');
    expect(phone.store.getState()).toMatchObject({ macs: [], activeMacId: null, snapshot: null });
    expect(vault.values.size).toBe(1);
  } finally {
    phone.dispose();
    await stop();
  }
});

test('reconnects after loss and suspends retries until the app returns to the foreground', async () => {
  const { a, uri, stop } = fixture();
  const phone = new Companion(new MemoryVault(), webRandom, async (...args: Parameters<typeof decrypt>) => {
    await Bun.sleep(3);
    return decrypt(...args);
  });
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    const first = a.peer;
    first!.socket.close();
    await waitFor(() => a.peer !== first && phone.store.getState().status === 'online');
    const beforeBackground = phone.store.getState().snapshot;
    phone.setForeground(false);
    expect(phone.store.getState().snapshot).toBe(beforeBackground);
    await expect(phone.run('state.getNow', {})).rejects.toThrow('断开');
    const reads = a.calls.length;
    await Bun.sleep(350);
    expect(a.calls.length).toBe(reads);
    expect(phone.store.getState().status).toBe('offline');
    phone.setForeground(true);
    phone.setForeground(true);
    await connected(phone, a);
    expect(phone.store.getState().snapshot?.macInfo.macId).toBe(a.macId);
  } finally {
    phone.dispose();
    await stop();
  }
});

test('authenticates channel order, applies newer snapshots and merges live traces by route', async () => {
  const { a, b, uri, stop } = fixture();
  const phone = new Companion(new MemoryVault());
  const trace = (routeId: string, status: LiveRouteTraceItem['status']): LiveRouteTraceItem => ({
    routeId, status, startedAt: instant, agentId: 'fixture', agentName: 'Fixture', requestedModel: 'model', attempts: [],
  });
  const sync = (params: object) => ({ kind: 'event', method: 'state.sync', params });
  const batch = (inFlightCount: number, items: LiveRouteTraceItem[]) => ({ kind: 'event', method: 'trace.batch', params: { inFlightCount, items } });
  try {
    phone.setLive(true);
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    await waitFor(() => a.calls.includes('trace.subscribe'));
    const peer = a.peer!;
    const invalid = sync({ full: snapshot(a, 99), revision: 99 });
    push(a, invalid, { seq: peer.sent + 2 });
    push(a, invalid, { seq: peer.sent });
    push(a, invalid, { seq: peer.sent + 1, channel: randomId() });
    push(a, invalid, { seq: peer.sent + 1, key: new Uint8Array(32) });
    push(a, sync({ full: { ...snapshot(a, 99), agents: 'invalid' }, revision: 99 }), { seq: peer.sent + 1 });
    push(a, sync({ full: snapshot(b, 99), revision: 99 }), { seq: peer.sent + 1 });
    push(a, sync({ patch: { profiles: [{ name: '新配置', active: true }] }, revision: 2 }));
    push(a, sync({ full: snapshot(a), revision: 1 }));
    push(a, batch(2, [trace('one', 'in_flight'), trace('two', 'in_flight')]));
    push(a, batch(1, [trace('one', 'ok')]));
    await waitFor(() => phone.store.getState().traces.inFlightCount === 1);
    expect(phone.store.getState().snapshot).toMatchObject({ revision: 2, profiles: [{ name: '新配置', active: true }] });
    expect(phone.store.getState().traces.items.map(({ routeId, status }) => [routeId, status])).toEqual([['one', 'ok'], ['two', 'in_flight']]);
    phone.setLive(false);
    await waitFor(() => a.calls.includes('trace.unsubscribe'));
    push(a, batch(2, [trace('three', 'in_flight')]));
    const result = await phone.run('account.test', { accountPin: 'fixture' });
    expect(result).toEqual({ ok: false, errorText: 'Mac 未完成操作，请重试。' });
    expect(phone.store.getState().traces.items).toHaveLength(2);
  } finally {
    phone.dispose();
    await stop();
  }
});

test('dispatches rapid bot.chat.event thinking, text and changed frames in order without drops', async () => {
  const { a, uri, stop } = fixture();
  const phone = new Companion(new MemoryVault());
  const received: Array<{ kind: string; chatId: string }> = [];
  const off = phone.onBotChatEvent(event => received.push({ kind: event.kind, chatId: event.chatId }));
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    const chatA = randomId();
    const chatB = randomId();
    const msgA = randomId();
    const msgB = randomId();
    push(a, { kind: 'event', method: 'bot.chat.event', params: { kind: 'thinking', chatId: chatA, messageId: msgA, thinking: '先核对额度', thinkingMs: 800 } });
    push(a, { kind: 'event', method: 'bot.chat.event', params: { kind: 'text', chatId: chatB, messageId: msgB, text: '会话 B 流式片段' } });
    push(a, { kind: 'event', method: 'bot.chat.event', params: { kind: 'text', chatId: chatA, messageId: msgA, text: '### 结论\n额度充足', thinkingMs: 1200 } });
    push(a, { kind: 'event', method: 'bot.chat.event', params: { kind: 'changed', chatId: chatA, revision: 5 } });
    push(a, { kind: 'event', method: 'bot.chat.event', params: { kind: 'changed', chatId: chatB, revision: 6 } });
    await waitFor(() => received.length === 5);
    expect(received).toEqual([
      { kind: 'thinking', chatId: chatA },
      { kind: 'text', chatId: chatB },
      { kind: 'text', chatId: chatA },
      { kind: 'changed', chatId: chatA },
      { kind: 'changed', chatId: chatB },
    ]);
  } finally {
    off();
    phone.dispose();
    await stop();
  }
});

test('network loss preserves the page, blocks writes and logs only timings across recovery', async () => {
  const { a, b, uri, stop } = fixture();
  const phone = new Companion(new MemoryVault());
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    const snapshot = phone.store.getState().snapshot;
    phone.networkChanged(false);
    expect(phone.store.getState().snapshot).toBe(snapshot);
    await expect(phone.run('profile.apply', { name: 'work' })).rejects.toThrow('断开');
    phone.networkChanged(true);
    await connected(phone, a);
    expect(a.calls).not.toContain('profile.apply');
    expect(phone.diagnostics().map(item => item.event)).toContain('recovered');
    for (const secret of [a.accessToken, a.hostname, a.macId]) expect(JSON.stringify(phone.diagnostics())).not.toContain(secret);
    await phone.bind(uri(b), '第二台');
    expect(phone.store.getState().snapshot).toBeNull();
    await connected(phone, b);
    expect(phone.diagnostics().map(item => item.event)).not.toContain('network');
  } finally { phone.dispose(); await stop(); }
});

test('an old bridge downgrades once while an unresponsive encrypted peer is replaced', async () => {
  const { a, b, uri, stop } = fixture();
  const first = new Companion(new MemoryVault());
  const second = new Companion(new MemoryVault());
  a.probe = 'old';
  b.probe = 'silent';
  try {
    await first.bind(uri(a), '手机');
    await second.bind(uri(b), '手机');
    await connected(first, a);
    await connected(second, b);
    const old = a.peer;
    const dead = b.peer;
    await Bun.sleep(15_500);
    await connected(second, b);
    expect(a.peer).toBe(old);
    expect(b.peer).not.toBe(dead);
    expect(first.diagnostics().map(item => item.event)).toContain('legacy');
    expect(second.diagnostics().map(item => item.event)).toContain('timeout');
  } finally { first.dispose(); second.dispose(); await stop(); }
}, 22_000);


test('relay restart may reject presence before the Mac registers, persistent denial clears data', async () => {
  const { a, uri, stop } = fixture();
  const phone = new Companion(new MemoryVault());
  try {
    await phone.bind(uri(a), '手机');
    await connected(phone, a);
    const first = a.peer;
    const snapshot = phone.store.getState().snapshot;
    a.missingRoom = 2;
    a.peer!.socket.close();
    await waitFor(() => a.missingRoom === 0 && phone.store.getState().status === 'offline');
    expect(phone.store.getState().snapshot).toBe(snapshot);
    await expect(phone.run('state.getNow', {})).rejects.toThrow('断开');
    await waitFor(() => a.peer !== first);
    await connected(phone, a);
    a.missingRoom = 3;
    phone.reconnect();
    await waitFor(() => !phone.store.getState().snapshot);
    expect(phone.store.getState().status).toBe('offline');
  } finally { phone.dispose(); await stop(); }
}, 10_000);
