import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_RELAY, createPairUri, isPrivateIPv4, macControlSchema, normalizeRelay, parseAction, parsePairUri,
  randomId, randomSecret, relayControlSchema, relayTransport, rpcEventSchema, snapshotPatchSchema, xPublicKey,
} from './index';

describe('transport protocol', () => {
  test('normalizes secure origins and the supported local IPv4 ranges', () => {
    for (const host of ['10.0.1.2', '172.16.1.1', '172.31.255.254', '192.168.2.20', '169.254.7.8']) {
      expect(isPrivateIPv4(host)).toBe(true);
      expect(normalizeRelay(`ws://${host}:18787/`)).toBe(`ws://${host}:18787`);
    }
    for (const origin of [DEFAULT_RELAY, 'wss://example.com:8443', 'ws://localhost:8787', 'ws://127.0.0.1:8787', 'ws://[::1]:8787']) {
      expect(normalizeRelay(origin)).toBe(origin);
    }
    for (const origin of ['ws://example.com', 'ws://172.15.1.1', 'ws://172.32.1.1', 'ws://8.8.8.8',
      'wss://example.com/path', 'wss://example.com?key=value', 'wss://user:secret@example.com', 'wss://example.com/#hash']) {
      expect(() => normalizeRelay(origin)).toThrow();
    }
    expect(isPrivateIPv4('192.168.1.256')).toBe(false);
  });

  test('pairing retains only the selected relay and classifies the same origins on both ends', () => {
    for (const relay of [DEFAULT_RELAY, 'wss://vps.example.com', 'ws://192.168.1.9:18787']) {
      const link = { v: 1 as const, relay, macId: randomId(), otp: randomSecret(), pub: xPublicKey(randomSecret()), name: '工作 Mac' };
      const uri = createPairUri(link);
      expect(parsePairUri(uri)).toEqual(link);
      expect(new URL(uri).searchParams.has('key')).toBe(false);
    }
    expect(relayTransport(DEFAULT_RELAY).kind).toBe('official');
    expect(relayTransport('wss://vps.example.com')).toEqual({ kind: 'vps', host: 'vps.example.com' });
    expect(relayTransport('ws://192.168.1.9:18787')).toEqual({ kind: 'lan', host: '192.168.1.9' });
    expect(relayTransport('ws://127.0.0.1:8787', 'ws://127.0.0.1:8787').kind).toBe('official');
  });

  test('adds KEY control frames and optional transport without changing business actions', () => {
    for (const packet of [{ type: 'relay.keyRequired' }, { type: 'relay.quota', usedBytes: 12, quotaBytes: 1024 }, { type: 'relay.quotaExceeded' }] as const) {
      expect(relayControlSchema.parse(packet)).toEqual(packet);
    }
    const key = `mmk_${randomSecret()}`;
    expect(macControlSchema.parse({ type: 'relay.useKey', key })).toEqual({ type: 'relay.useKey', key });
    expect(macControlSchema.safeParse({ type: 'relay.useKey', key: 'white space' }).success).toBe(false);
    const transport = { kind: 'official' as const, host: 'magpie.dwy520ryj.xin', quota: { usedBytes: 12, quotaBytes: 1024 } };
    expect(snapshotPatchSchema.parse({ transport })).toEqual({ transport });
    expect(snapshotPatchSchema.omit({ transport: true }).parse({ transport })).toEqual({});
    expect(snapshotPatchSchema.parse({})).toEqual({});
    const event = { kind: 'event', channel: randomId(), seq: 1, method: 'transport.rebindRequired', params: {} } as const;
    expect(rpcEventSchema.parse(event)).toEqual(event);
    expect(parseAction(event.method, event.params)).toBeUndefined();
  });
});
