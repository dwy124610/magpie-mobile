import { expect, test } from 'bun:test';
import { DEFAULT_RELAY, createPairUri, randomId, randomSecret, xPublicKey } from '@magpie-mobile/protocol';
import { connectionIssueForClose, macRelayLabel, pairRelayPreview, relayUnavailable } from './transport';

const link = (relay: string) => createPairUri({ v: 1, macId: randomId(), name: 'Mac', relay,
  otp: randomSecret(), pub: xPublicKey(randomSecret()) });

test('pairing previews official, VPS and LAN links before submission', () => {
  expect(pairRelayPreview(link(DEFAULT_RELAY))).toBe('将通过官方中继连接');
  expect(pairRelayPreview(link('wss://relay.example.com'))).toBe('将通过自建中继连接');
  expect(pairRelayPreview(link('ws://192.168.1.8:18787'))).toBe('将通过局域网连接');
  expect(pairRelayPreview(link('ws://127.0.0.1:18787'), 'ws://127.0.0.1:18787')).toBe('将通过官方中继连接');
  expect(pairRelayPreview('not a pairing link')).toBeNull();
});

test('each Mac uses its own relay and only the online official Mac shows live quota', () => {
  const transport = { kind: 'official' as const, host: 'magpie.dwy520ryj.xin',
    quota: { usedBytes: 3.8 * 1024 ** 3, quotaBytes: 10 * 1024 ** 3 } };
  expect(macRelayLabel(DEFAULT_RELAY, { online: true, transport })).toBe('官方 · 余 6.2 GiB');
  expect(macRelayLabel(DEFAULT_RELAY, { online: false, transport })).toBe('官方');
  expect(macRelayLabel('ws://192.168.1.9:18787')).toBe('局域网 · 192.168.1.9');
  expect(macRelayLabel('wss://my-relay.example.com')).toBe('自建 · my-relay.example.com');
  expect(macRelayLabel(DEFAULT_RELAY, { online: true })).toBe('官方 · 已连接');
  expect(macRelayLabel(DEFAULT_RELAY, { online: false, issue: 'quota_exceeded' })).toBe('官方 · 流量已用尽');
  expect(macRelayLabel(DEFAULT_RELAY, { online: true, transport: { ...transport, quota: { usedBytes: 110, quotaBytes: 100 } } }))
    .toBe('官方 · 余 0.0 GiB');
});

test('connection guidance distinguishes the relay without guessing a transport change', () => {
  expect(relayUnavailable('ws://192.168.1.9:18787')).toContain('同一 Wi-Fi');
  expect(relayUnavailable('ws://192.168.1.9:18787')).toContain('本地网络权限');
  expect(relayUnavailable('wss://my-relay.example.com')).toContain('自建中继');
  expect(relayUnavailable(DEFAULT_RELAY)).toContain('官方中继');
  expect(relayUnavailable(undefined)).toContain('如已更换连接方式');
  expect(connectionIssueForClose(4008)).toBe('quota_exceeded');
  expect(connectionIssueForClose(4011)).toBe('key_revoked');
  expect(connectionIssueForClose(1006)).toBeNull();
});
