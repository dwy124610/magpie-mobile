import { z } from 'zod';
import { bytes32, snapshotSchema, timestamp, transportId, transportQuotaSchema } from './state';
import type { TransportInfo } from './state';

export const DEFAULT_RELAY = 'wss://magpie.dwy520ryj.xin';
export const OTP_TTL = 300;
export const MAX_ENVELOPE_BYTES = 2 * 1024 * 1024;
export const RELAY_KEY_CLOSE = { quota_exceeded: 4008, key_required: 4009, key_invalid: 4010, key_revoked: 4011 } as const;
export const relayKeySchema = z.string().min(8).max(128).regex(/^[!-~]+$/);

export function relayKeyFailure(code: number) {
  return (Object.keys(RELAY_KEY_CLOSE) as Array<keyof typeof RELAY_KEY_CLOSE>).find(reason => RELAY_KEY_CLOSE[reason] === code);
}
export const envelopeSchema = z.strictObject({
  v: z.literal(1), senderId: transportId, targetId: transportId,
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  ct: z.string().min(22).max(MAX_ENVELOPE_BYTES - 256).regex(/^[A-Za-z0-9_-]+$/),
});
export type EncryptedEnvelope = z.infer<typeof envelopeSchema>;

export const pairLinkSchema = z.strictObject({
  v: z.literal(1), relay: z.string().url().max(512), macId: transportId,
  otp: bytes32, pub: bytes32, name: z.string().min(1).max(128),
});
export type PairLink = z.infer<typeof pairLinkSchema>;

export function isLanIPv4(host: string): boolean {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  const parts = host.split('.').map(Number);
  if (parts.some(part => part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function normalizeRelay(value: string): string {
  const target = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || isLanIPv4(target.hostname);
  if ((target.protocol !== 'wss:' && !(target.protocol === 'ws:' && local)) ||
    target.username || target.password || target.search || target.hash || target.pathname !== '/') {
    throw new Error('中继地址必须是安全的 WebSocket 地址');
  }
  return target.origin;
}
export function relayTransport(relay: string, officialRelay = DEFAULT_RELAY): TransportInfo {
  const url = new URL(normalizeRelay(relay));
  return { kind: url.origin === officialRelay ? 'official' : url.protocol === 'ws:' ? 'lan' : 'vps', host: url.hostname };
}
export function relayHttp(relay: string): string {
  return normalizeRelay(relay).replace(/^ws/, 'http');
}
export function createPairUri(input: PairLink): string {
  const { v, relay, macId, otp, pub, name } = pairLinkSchema.parse(input);
  const entries = { v: String(v), relay: normalizeRelay(relay), macId, otp, pub, name };
  return `magpie-mobile://pair?${Object.entries(entries).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}
export function parsePairUri(uri: string): PairLink {
  const parsed = new URL(uri.trim());
  if (parsed.protocol !== 'magpie-mobile:' || parsed.host !== 'pair' || (parsed.pathname && parsed.pathname !== '/') ||
    parsed.hash || parsed.username || parsed.password || parsed.searchParams.get('v') !== '1') {
    throw new Error('这不是 Magpie 的配对链接');
  }
  const { relay, ...data } = pairLinkSchema.parse({ v: 1, relay: parsed.searchParams.get('relay'),
    macId: parsed.searchParams.get('macId'), otp: parsed.searchParams.get('otp'),
    pub: parsed.searchParams.get('pub'), name: parsed.searchParams.get('name') });
  return { ...data, relay: normalizeRelay(relay) };
}

const type = z.literal;
const device = { mobileId: transportId, deviceName: z.string().trim().min(1).max(80), mobilePubKey: bytes32 };
export const pairClaimSchema = z.strictObject({ macId: transportId, otp: bytes32, ...device, proof: bytes32 });
export type PairClaim = z.infer<typeof pairClaimSchema>;
export const pairWelcomeSchema = z.strictObject({ accessToken: bytes32, snapshot: snapshotSchema });
export const pairAcceptedSchema = z.strictObject({ accepted: z.literal(true), encryptedWelcome: envelopeSchema });
const deviceAuthorization = z.strictObject({ mobileId: transportId, authHash: bytes32 });
export const macAuthSchema = z.strictObject({
  type: type('mac.authenticate'), publicKey: bytes32, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export const mobileAuthSchema = z.strictObject({ type: type('mobile.authenticate'), mobileId: transportId, accessToken: bytes32 });
export const macControlSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: type('relay.useKey'), key: relayKeySchema }),
  z.strictObject({ type: type('mobile.authorizations'), devices: z.array(deviceAuthorization).max(100) }),
  z.strictObject({ type: type('mobile.revoke'), mobileId: transportId }),
  z.strictObject({ type: type('pair.registerOtp'), otpHash: bytes32, ttlSec: z.number().int().min(1).max(OTP_TTL), requestId: transportId }),
  z.strictObject({ type: type('pair.accept'), mobileId: transportId, claimId: transportId, authHash: bytes32, encryptedWelcome: envelopeSchema }),
  z.strictObject({ type: type('pair.reject'), claimId: transportId }),
]);
export const relayControlSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: type('relay.challenge'), nonce: transportId }),
  z.strictObject({ type: type('relay.authenticated') }),
  z.strictObject({ type: type('relay.keyRequired') }),
  z.strictObject({ type: type('relay.quota'), ...transportQuotaSchema.shape }),
  z.strictObject({ type: type('relay.quotaExceeded') }),
  z.strictObject({ type: type('mac.presence'), online: z.boolean() }),
  z.strictObject({ type: type('mobile.presence'), mobileId: transportId, online: z.boolean() }),
  z.strictObject({ type: type('device.revoked') }),
  z.strictObject({ type: type('pair.otpRegistered'), requestId: transportId, expiresAt: timestamp }),
  z.strictObject({ type: type('pair.request'), claimId: transportId, otpHash: bytes32, ...device, proof: bytes32 }),
]);
export type RelayControl = z.infer<typeof relayControlSchema>;
