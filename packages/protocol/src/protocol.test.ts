import { describe, expect, test } from 'bun:test';
import { base64urlnopad } from '@scure/base';
import { gcm } from '@noble/ciphers/aes.js';
import { modelTraceReplySchema, modelTraceRequestSchema } from './modelTrace';
import {
  DEFAULT_RELAY, OTP_TTL, createPairUri, decrypt, deriveSessionKey, encrypt, macControlSchema, macIdForKey, normalizeRelay, otpHash, pairProof, parseAction, parsePairUri,
  randomId, randomSecret, relayControlSchema, relayHttp, relayTransport, rpcEventSchema, signRelayChallenge, signingPublicKey,
  snapshotPatchSchema, verifyRelayChallenge, xPublicKey,
} from './index';

describe('cross-platform protocol', () => {
  test('the recheck request has its own scope and older fingerprint replies still decode', () => {
    expect(modelTraceRequestSchema.parse({ op: 'start', mode: 'disabled' })).toEqual({ op: 'start', mode: 'disabled' });
    expect(modelTraceRequestSchema.safeParse({ op: 'start', mode: 'disabled', provider: 'codex' }).success).toBe(false);
    const accountIds = ['a'.repeat(43), 'b'.repeat(43)];
    expect(modelTraceRequestSchema.parse({ op: 'start', accountIds })).toEqual({ op: 'start', accountIds });
    expect(modelTraceRequestSchema.safeParse({ op: 'start', mode: 'disabled', accountIds }).success).toBe(false);
    expect(modelTraceReplySchema.parse({ providers: ['codex'], models: [], accounts: 2, total: 2, supported: 2,
      selectedAccountIds: accountIds, accountOptions: [{ id: accountIds[0], label: 'Account A', enabled: false }] }))
      .toHaveProperty('selectedAccountIds', accountIds);
    expect(modelTraceReplySchema.safeParse({ version: 1, manage: true, active: null, scheduled: false, history: [], blocked: [] }).success).toBe(true);
    expect(modelTraceReplySchema.parse({ version: 1, manage: true, active: null, scheduled: false, history: [], blocked: [],
      disabledRecheck: true })).toHaveProperty('disabledRecheck', true);
  });

  test('uses the intended relay for HTTP claim, WebSocket and pairing URI', () => {
    const pair = { v: 1 as const, macId: randomId(), otp: randomSecret(), pub: xPublicKey(randomSecret()), name: '测试' };
    const relays = [DEFAULT_RELAY, 'wss://relay.example.com:8443', 'ws://127.0.0.1:18787', 'ws://10.1.2.3',
      'ws://172.31.2.3', 'ws://192.168.1.2:18787', 'ws://169.254.2.3'];
    for (const relay of relays) {
      const uri = createPairUri({ ...pair, relay });
      expect(parsePairUri(uri)).toEqual({ ...pair, relay });
      expect(new URL(uri).searchParams.has('key')).toBe(false);
      expect(relayHttp(relay)).toBe(relay.replace(/^ws/, 'http'));
    }
    expect(relayTransport(DEFAULT_RELAY).kind).toBe('official');
    expect(relayTransport(relays[1]!).kind).toBe('vps');
    expect(relayTransport(relays[5]!).kind).toBe('lan');
    for (const relay of ['ws://8.8.8.8', 'ws://172.32.0.1', 'ws://relay.example.com', 'ws://192.168.1.2/health',
      'wss://relay.example.com?key=test', 'wss://user@relay.example.com']) expect(() => normalizeRelay(relay)).toThrow();
  });

  test('parses transport controls and a backward compatible snapshot patch', () => {
    const transport = { kind: 'official' as const, host: 'magpie.dwy520ryj.xin', quota: { usedBytes: 1, quotaBytes: 2 } };
    expect(snapshotPatchSchema.parse({ transport }).transport).toEqual(transport);
    expect(snapshotPatchSchema.omit({ transport: true }).parse({ transport })).toEqual({});
    expect(snapshotPatchSchema.parse({})).toEqual({});
    const request = { type: 'relay.useKey', key: `mmk_${randomSecret()}` };
    expect(macControlSchema.safeParse(request).success).toBe(true);
    for (const control of [{ type: 'relay.keyRequired' }, { type: 'relay.quota', ...transport.quota }, { type: 'relay.quotaExceeded' }] as const) {
      expect(relayControlSchema.parse(JSON.parse(JSON.stringify(control)))).toEqual(control);
    }
    const event = { kind: 'event', channel: randomId(), seq: 1, method: 'transport.rebindRequired', params: {} } as const;
    expect(rpcEventSchema.parse(event)).toEqual(event);
  });
  test('exchanges the same ciphertext as v1, including full-size snapshot payloads', () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const sender = randomId(), target = randomId(), utf8 = new TextEncoder();
    const aad = utf8.encode(JSON.stringify(['magpie-mobile/envelope/1', sender, target]));
    for (const length of [1, 2, 3, 65536]) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = { text: '喜'.repeat(length) };
      const previous = base64urlnopad.encode(gcm(key, iv, aad).encrypt(utf8.encode(JSON.stringify(payload))));
      const frame = encrypt(key, sender, target, payload, () => iv);
      expect(frame.ct).toBe(previous);
      expect(decrypt(key, { ...frame, ct: previous }, sender, target)).toEqual(payload);
      expect(() => decrypt(key, { ...frame, ct: previous + '=' }, sender, target)).toThrow();
    }
  });
  test('pairs by QR across UTF-8 names and derives the same session key', () => {
    const macId = randomId();
    const mobileId = randomId();
    const macKey = randomSecret();
    const mobileKey = randomSecret();
    const link = { v: 1 as const, relay: DEFAULT_RELAY, macId, otp: randomSecret(), pub: xPublicKey(macKey), name: '开发 Mac & 测试' };
    expect(parsePairUri(createPairUri(link))).toEqual(link);
    const atPhone = deriveSessionKey(mobileKey, link.pub, macId, mobileId);
    const atMac = deriveSessionKey(macKey, xPublicKey(mobileKey), macId, mobileId);
    expect(atPhone).toEqual(atMac);
    const event = { kind: 'result', message: '状态已经更新' };
    const frame = encrypt(atMac, macId, mobileId, event);
    expect(JSON.stringify(frame)).not.toContain(event.message);
    expect(decrypt(atPhone, frame, macId, mobileId)).toEqual(event);
    const other = randomId();
    expect(() => decrypt(atPhone, { ...frame, senderId: other }, other, mobileId)).toThrow();
  });
  test('binds the Mac room identity to its signing key and the pair proof to the mobile key', () => {
    const signingKey = randomSecret();
    const publicKey = signingPublicKey(signingKey);
    const macId = macIdForKey(publicKey);
    const nonce = randomId();
    expect(verifyRelayChallenge(publicKey, macId, nonce, signRelayChallenge(signingKey, macId, nonce))).toBe(true);
    const otp = randomSecret();
    const device = { mobileId: randomId(), deviceName: '测试手机', mobilePubKey: xPublicKey(randomSecret()) };
    expect(pairProof(otp, macId, device)).not.toBe(pairProof(otp, macId, { ...device, mobilePubKey: xPublicKey(randomSecret()) }));
  });
  test('keeps v1 cost fields readable without conflating unknown and reported zero', () => {
    const session = { sessionId: 'qa-session', agentId: 'opencode', agentName: 'OpenCode', projectFolder: 'qa/project',
      title: '', model: 'fixture/model', activeState: 'idle' as const, updatedAt: '2026-12-03T12:00:00Z', totalTokens: 32, costUsd: 0 };
    const oldSession = snapshotPatchSchema.shape.recentSessions.unwrap().element.omit({ costComplete: true });
    for (const costComplete of [undefined, false, true]) {
      const recentSessions = [{ ...session, costComplete }];
      expect(oldSession.parse(recentSessions[0])).toEqual(session);
      expect(snapshotPatchSchema.parse({ recentSessions }).recentSessions?.[0]?.costComplete).toBe(costComplete);
    }
  });

  test('keeps v1 accountHint optional for forward and backward compatibility', () => {
    const quota = {
      providerId: 'openai', providerName: 'OpenAI', accountPin: 'pin-1', kind: 'account' as const,
      displayLabel: '主力号', enabled: true, signInStatus: 'ok' as const, windows: [],
    };
    const oldQuota = snapshotPatchSchema.shape.quotas.unwrap().element.omit({ accountHint: true });
    expect(oldQuota.parse({ ...quota, accountHint: 'alice@example.com' })).toEqual(quota);
    expect(snapshotPatchSchema.parse({ quotas: [{ ...quota, accountHint: 'alice@example.com' }] }).quotas?.[0]?.accountHint).toBe('alice@example.com');
    expect(snapshotPatchSchema.parse({ quotas: [quota] }).quotas?.[0]?.accountHint).toBeUndefined();
  });

  test('validates allowed phone-to-Mac actions by method', () => {
    const changes = { providerId: 'example', accountWeights: { seat: 2 }, limitRestOff: false };
    expect(parseAction('provider.setPoolAndPolicy', changes)).toEqual({ method: 'provider.setPoolAndPolicy', params: changes });
    expect(parseAction('group.update', { groupId: 'g', strategy: 'order', intentSureThreshold: 2, rules: [], members: [] })).toBeUndefined();
    expect(parseAction('state.getNow', { raw: 'not a field' })).toBeUndefined();
  });

  test('uses a 5-minute OTP TTL while keeping legacy 60s registration valid', () => {
    expect(OTP_TTL).toBe(300);
    const base = { type: 'pair.registerOtp' as const, otpHash: otpHash(randomSecret()), requestId: randomId() };
    expect(macControlSchema.safeParse({ ...base, ttlSec: OTP_TTL }).success).toBe(true);
    expect(macControlSchema.safeParse({ ...base, ttlSec: 60 }).success).toBe(true);
    for (const ttlSec of [0, -1, OTP_TTL + 1, 60.5]) {
      expect(macControlSchema.safeParse({ ...base, ttlSec }).success).toBe(false);
    }
  });
});
