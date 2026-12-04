import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  channelReadySchema, configCard, decrypt, deriveSessionKey, encrypt, envelopeSchema, MAX_ENVELOPE_BYTES, pairAcceptedSchema, pairProof, pairWelcomeSchema,
  parsePairUri, quotaCard, randomId, randomSecret, relayClaimToken, rpcEventSchema, rpcReplySchema, xPublicKey,
} from '@magpie-mobile/protocol';
import { Companion } from '../apps/mobile/src/companion';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { startRelay } from '../packages/relay/src/server';
import { botFixture, FIXTURE_BACKUP, FIXTURE_PRIMARY, fixtureMac } from './bot-fixture';

async function until(condition: () => boolean, reason: string, max = 2500) {
  const stop = Date.now() + max;
  while (Date.now() < stop && !condition()) await Bun.sleep(10);
  if (!condition()) throw new Error(reason);
}

test('Mac local page + two channels: settings synchronize, unregistered v1 sequence remains readable, restart reads one result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-bridge-e2e-'));
  const relay = startRelay({ port: 0 });
  const address = `ws://127.0.0.1:${relay.port}`;
  const disk = new IdentityStore(dir);
  const mac = { ...fixtureMac, macId: disk.current.macId };
  const fake = botFixture({ mac });
  const bridge = new MobileBridge(address, mac, disk, fake.host);
  const unused = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const port = unused.port!;
  await unused.stop(true);
  const page = serveBindingPage(port, bridge);
  const origin = `http://127.0.0.1:${port}`;
  const memory = new Map<string, string>();
  const client = new Companion({
    async get(key) { return memory.get(key) ?? null; },
    async set(key, value) { memory.set(key, value); },
    async remove(key) { memory.delete(key); },
  });
  const current = () => client.store.getState();
  let legacy: WebSocket | undefined;
  let legacyError: unknown;
  const oldMethods: string[] = [];
  try {
    bridge.start();
    await until(() => bridge.status().connected, 'fixture bridge did not connect');
    const token = /name="bridge-session" content="([^"]+)"/.exec(await (await fetch(origin)).text())?.[1];
    expect(token).toBeDefined();
    const api = (path: string, data?: object) => fetch(origin + '/api/bot/' + path, data ? {
      method: 'POST', headers: { 'X-Magpie-Bridge': token!, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    } : { headers: { 'X-Magpie-Bridge': token! } });
    expect((await fetch(origin + '/api/bot/state')).status).toBe(403);
    expect((await fetch(origin + '/api/bot/state', { headers: { 'X-Magpie-Bridge': token!, Origin: 'https://unrelated.invalid' } })).status).toBe(404);
    const pending = await api('self-test', { slot: 'primary', target: { model: FIXTURE_BACKUP, accountPin: 'seat-b' } });
    expect(await pending.json()).toMatchObject({ ok: true, target: { model: FIXTURE_BACKUP } });
    expect(await (await api('state')).json()).toMatchObject({ config: { enabled: false } });

    await client.load();
    await client.bind((await bridge.createPairing()).uri, 'Bot protocol QA');
    await until(() => current().status === 'online', 'phone not connected');
    expect(current().bot).toBeNull();
    await client.run('bot.getState', {});

    // This second channel uses the original result/event surface and does not
    // advertise Bot support. A single unknown event would stop its sequence.
    const pair = parsePairUri((await bridge.createPairing()).uri);
    const privateKey = randomSecret();
    const device = { mobileId: randomId(), mobilePubKey: xPublicKey(privateKey), deviceName: 'v1 replay' };
    const proof = pairProof(pair.otp, mac.macId, device);
    const claimed = await fetch(`http://127.0.0.1:${relay.port}/pair/claim`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...device, proof, otp: relayClaimToken(pair.otp), macId: mac.macId }),
    });
    const envelope = pairAcceptedSchema.parse(await claimed.json()).encryptedWelcome;
    const key = deriveSessionKey(privateKey, pair.pub, mac.macId, device.mobileId);
    const { accessToken } = pairWelcomeSchema.parse(decrypt(key, envelope, mac.macId, device.mobileId));
    legacy = new WebSocket(`${address}/ws/mobile/${mac.macId}`);
    const old = legacy;
    const nonce = randomId();
    let channel = '';
    let inbound = 0, outbound = 0;
    const send = (body: object) => old.send(JSON.stringify(encrypt(key, device.mobileId, mac.macId, body)));
    const call = (method: string) => send({ kind: 'call', channel, seq: ++outbound, id: randomId(), method, params: {} });
    old.onopen = () => old.send(JSON.stringify({ type: 'mobile.authenticate', accessToken, mobileId: device.mobileId }));
    old.onmessage = ({ data }) => {
      try {
        const packet = JSON.parse(String(data));
        if (packet.type === 'mac.presence' && packet.online) return send({ kind: 'hello', nonce });
        const frame = envelopeSchema.safeParse(packet);
        if (!frame.success) return;
        expect(Buffer.byteLength(String(data))).toBeLessThan(MAX_ENVELOPE_BYTES);
        expect(String(data)).not.toContain('主力号');
        const payload = decrypt(key, frame.data, mac.macId, device.mobileId);
        const ready = channelReadySchema.safeParse(payload);
        if (ready.success) { channel = ready.data.channel; call('state.getNow'); call('trace.subscribe'); return; }
        const reply = rpcReplySchema.safeParse(payload);
        const event = rpcEventSchema.safeParse(payload);
        const decoded = reply.success ? reply.data : event.success ? event.data : undefined;
        if (!decoded || decoded.kind === 'event' && (decoded.method === 'bot.event' || decoded.method === 'bot.chat.event')) {
          throw new Error('A legacy peer received an unknown frame');
        }
        expect(decoded.channel).toBe(channel);
        expect(decoded.seq).toBe(++inbound);
        if (decoded.kind === 'event') oldMethods.push(decoded.method);
      } catch (error) { legacyError = error; }
    };
    await until(() => oldMethods.includes('trace.batch') || !!legacyError, 'legacy trace stream did not start');
    expect(legacyError).toBeUndefined();

    const start = performance.now();
    const saved = await api('config', { enabled: true, primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a' });
    expect(saved.ok).toBe(true);
    await until(() => current().bot?.config.primaryModel === FIXTURE_PRIMARY, 'Mac settings did not reach phone', 1000);
    expect(performance.now() - start).toBeLessThan(1000);
    const phoneSave = performance.now();
    await client.run('bot.configure', { rules: { checkinAlert: false } });
    expect(await (await api('state')).json()).toMatchObject({ config: { primaryModel: FIXTURE_PRIMARY, rules: { checkinAlert: false } } });
    expect(performance.now() - phoneSave).toBeLessThan(1000);
    expect(oldMethods).toContain('state.sync');
    expect(legacyError).toBeUndefined();

    const short = performance.now();
    const receipt = (await client.run('bot.ask', { preset: 'health', text: '体检建议' })).botReceipt!;
    expect(performance.now() - short).toBeLessThan(300);
    expect(current().bot?.messages.find(message => message.id === receipt.messageId)?.card).toMatchObject({ cardType: 'advice' });

    for (const preset of ['quotas', 'config'] as const) {
      const requestId = randomId();
      const snapshot = current().snapshot!;
      const expected = preset === 'quotas' ? quotaCard(snapshot) : configCard(snapshot);
      const params = { preset, text: `读取 ${preset}` };
      expect((await client.run('bot.ask', params, requestId)).botReceipt?.messageId).toBe(requestId);
      expect(current().bot?.messages.find(message => message.id === requestId)?.card).toEqual(expected);
      await expect(client.run('bot.ask', params, requestId)).rejects.toThrow('该查询已提交');
      expect(current().bot?.messages.filter(message => message.id === requestId)).toHaveLength(1);
      expect(current().bot?.messages.filter(message => message.text === params.text)).toHaveLength(1);
    }

    const inquiry = (await client.run('bot.ask', { text:
      '请查本机额度 synthetic-a@example.test api_key=sentinel-secret\n```ts\nconst privateSnippet = 1;\n```',
    })).botReceipt!;
    await until(() => current().bot?.messages.some(message => message.id === inquiry.messageId && message.status === 'done') === true,
      'sanitized account inquiry did not return');
    expect(fake.prompts.length).toBeGreaterThan(1);
    expect(JSON.stringify(fake.prompts.map(call => call.body))).not.toMatch(/example\.test|sentinel-secret|privateSnippet/);
    expect(fake.actions).toHaveLength(0);

    const chatList = (await client.run('bot.chat', { kind: 'list' })).botChat;
    expect(chatList?.kind === 'list' && chatList.chats[0]?.title).toBe('原有对话');
    const newId = randomId();
    const sendChat = { kind: 'send', preset: 'quotas', text: '新对话额度快照' } as const;
    const newChat = (await client.run('bot.chat', sendChat, newId)).botChat;
    expect(newChat).toEqual({ kind: 'sent', chatId: newId, messageId: newId });
    expect((await client.run('bot.chat', sendChat, newId)).botChat).toEqual(newChat);
    await until(() => current().botChatEvent?.chatId === newId, 'negotiated channel did not receive a chat event');
    expect(current().bot?.messages.some(message => message.id === newId)).toBe(false);

    client.reconnect();
    await until(() => current().status === 'online' && current().bot?.messages.some(message => message.id === receipt.messageId) === true, 'did not restore Bot state');
    await client.run('bot.getState', {});
    expect(current().bot?.messages.filter(message => message.id === receipt.messageId)).toHaveLength(1);
    await client.run('bot.chat', { kind: 'list' });
    const reopened = (await client.run('bot.chat', { kind: 'open', chatId: newId })).botChat;
    expect(reopened?.kind === 'open' && reopened.items.map(item => item.message.role)).toEqual(['user', 'assistant']);
    expect(legacyError).toBeUndefined();
    await client.unbind();
    expect(disk.current.pairedMobiles).toHaveLength(1);
  } finally {
    legacy?.close();
    client.dispose();
    bridge.stop();
    await page.stop(true);
    await relay.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
