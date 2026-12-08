import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macIdForKey, pushGrantSchema, pushTicketNonce, randomId, randomSecret, relayAccessHash, signRelayChallenge, signingPublicKey } from '@magpie-mobile/protocol';
import { QuotaPush } from './quotaPush';

const minute = 60_000;
const token = 'ExpoPushToken[fixture_demo_token]';

test('quota push requires proof, scopes grants and sends only generic content once across a restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'magpie-quota-push-'));
  const path = join(directory, 'push.sqlite');
  const signingKey = randomSecret();
  const publicKey = signingPublicKey(signingKey);
  const binding = { macId: macIdForKey(publicKey), mobileId: randomId() };
  const providerToken = randomSecret();
  let now = Date.now();
  let attempts = 0;
  const dispatched: Array<{ channelId: string; title: string; body: string; ttl: number; data: Record<string, string> }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    if (url.endsWith('/getReceipts')) return Response.json({ data: {
      'alert-ticket': { status: 'error', details: { error: 'DeviceNotRegistered' } },
    } });
    if (payload.data.type === 'magpie-quota-alert' && attempts++ === 0) return new Response(null, { status: 429 });
    dispatched.push(payload);
    return Response.json({ data: { status: 'ok', id: 'alert-ticket' } });
  }) as typeof fetch;
  const open = () => new QuotaPush(path, providerToken, fetcher, () => now, () => {});
  let push = open();
  const post = (operation: string, payload: object, capability?: string) => push.request(operation,
    new Request(`https://fixture.invalid/${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(capability ? { Authorization: `Bearer ${capability}` } : {}) },
      body: JSON.stringify(payload),
    }));
  try {
    const pushTicket = (mobileId: string) => {
      const expiresAt = now + 3 * minute;
      const signature = signRelayChallenge(signingKey, binding.macId, pushTicketNonce(mobileId, relayAccessHash(token), expiresAt));
      return { publicKey, signature, expiresAt };
    };
    const enable = async (device: typeof binding) => {
      const challenge = await post('challenge', { ...device, token, ticket: pushTicket(device.mobileId) });
      expect(challenge.status).toBe(201);
      const { id } = await challenge.json() as { id: string };
      expect((await post('confirm', { id, nonce: randomSecret() })).status).toBe(403);
      const data = dispatched.find(message => message.data.id === id)!.data;
      expect(data.type).toBe('magpie-quota-challenge');
      const confirmation = { id, nonce: data.nonce };
      const accepted = await post('confirm', confirmation);
      expect(accepted.status).toBe(201);
      expect((await post('confirm', confirmation)).status).toBe(403);
      return pushGrantSchema.parse(await accepted.json()).capability;
    };
    expect((await post('challenge', { ...binding, mobileId: randomId(), token, ticket: pushTicket(binding.mobileId) })).status).toBe(403);
    const capability = await enable(binding);
    const anotherBinding = { ...binding, mobileId: randomId() };
    expect((await post('verify', anotherBinding, capability)).status).toBe(403);
    expect((await post('verify', binding, capability)).status).toBe(200);
    const send = { ...binding, alertId: randomId(), expiresAt: now + 20 * minute };
    expect((await post('send', { ...send, text: 'provider account data' }, capability)).status).toBe(400);
    expect((await post('send', { ...send, mobileId: anotherBinding.mobileId }, capability)).status).toBe(403);
    expect((await post('send', { ...send, expiresAt: now }, capability)).status).toBe(410);
    expect((await post('send', send, capability)).status).toBe(202);
    await push.close();
    push = open();
    // Keep a short-lived send queued while the prior throttled delivery retries.
    now += 2 * minute;
    const expiresBeforeRetry = { ...send, alertId: randomId(), expiresAt: now + 10 };
    expect((await post('send', expiresBeforeRetry, capability)).status).toBe(202);
    now += minute;
    await push.close();
    push = open();
    expect((await post('send', send, capability)).status).toBe(202);
    const alerts = () => dispatched.filter(event => event.data.type === 'magpie-quota-alert');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ channelId: 'subscription-quota', body: 'Magpie 管家有一条订阅额度提醒' });
    expect(alerts()[0]!.data).toEqual({ type: 'magpie-quota-alert', macId: binding.macId, alertId: send.alertId });
    expect(alerts()[0]!.ttl).toBeLessThanOrEqual(20 * 60);
    const anotherCapability = await enable(anotherBinding);
    expect((await post('revoke', {}, anotherCapability)).status).toBe(200);
    expect((await post('send', { ...send, mobileId: anotherBinding.mobileId }, anotherCapability)).status).toBe(403);
    now += 16 * minute;
    expect((await post('send', { ...send, alertId: randomId(), expiresAt: now + minute }, capability)).status).toBe(202);
    for (let attempt = 0; attempt < 10 && (await post('verify', binding, capability)).status !== 403; attempt++) await Bun.sleep(10);
    expect((await post('verify', binding, capability)).status).toBe(403);
    expect(alerts()).toHaveLength(1);
  } finally {
    await push.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('model fingerprint delivery keeps its own grant and opens the affected run', async () => {
  const key = randomSecret();
  const publicKey = signingPublicKey(key);
  const binding = { macId: macIdForKey(publicKey), mobileId: randomId() };
  const events: Array<{ data: Record<string, string>; channelId: string }> = [];
  const fetcher = (async (_url: string, options: RequestInit) => {
    events.push(JSON.parse(String(options.body)));
    return Response.json({ data: { status: 'ok', id: 'fingerprint-ticket' } });
  }) as typeof fetch;
  const service = new QuotaPush(':memory:', randomSecret(), fetcher, Date.now, () => {});
  const send = (operation: string, body: object, secret?: string) => service.request(operation,
    new Request('https://fixture.invalid/push', { method: 'POST',
      body: JSON.stringify(body), headers: secret ? { Authorization: 'Bearer ' + secret } : undefined }));
  async function register(topic: 'quota' | 'modeltrace') {
    const expiresAt = Date.now() + 30_000;
    const ticket = { publicKey, expiresAt,
      signature: signRelayChallenge(key, binding.macId, pushTicketNonce(binding.mobileId, relayAccessHash(token), expiresAt, topic)) };
    if (topic === 'modeltrace') expect((await send('challenge', { ...binding, token, ticket })).status).toBe(403);
    const started = await send('challenge', { ...binding, topic, token, ticket });
    expect(started.status).toBe(201);
    const { id } = await started.json() as { id: string };
    const nonce = events.find(event => event.data.id === id)?.data.nonce;
    return pushGrantSchema.parse(await (await send('confirm', { id, nonce })).json()).capability;
  }
  try {
    const quota = await register('quota');
    const trace = await register('modeltrace');
    const run = crypto.randomUUID();
    const event = { ...binding, alertId: run, expiresAt: Date.now() + 60_000 };
    expect((await send('verify', binding, quota)).status).toBe(200);
    expect((await send('verify', binding, trace)).status).toBe(403);
    expect((await send('send', { ...event, topic: 'modeltrace' }, quota)).status).toBe(403);
    expect((await send('send', { ...event, topic: 'modeltrace' }, trace)).status).toBe(202);
    expect((await send('send', { ...event, topic: 'modeltrace' }, trace)).status).toBe(202);
    await service.close();
    expect(events.filter(item => item.channelId === 'model-fingerprints' && item.data.type !== 'magpie-quota-challenge'))
      .toEqual([expect.objectContaining({ data: { type: 'magpie-modeltrace-alert', macId: binding.macId, alertId: run } })]);
  } catch (error) {
    await service.close().catch(() => {});
    throw error;
  }
});
