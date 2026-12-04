import { gcm } from '@noble/ciphers/aes.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64url, base64urlnopad } from '@scure/base';
import { envelopeSchema } from './wire';
import type { EncryptedEnvelope, PairClaim } from './wire';

export type RandomBytes = (size: number) => Uint8Array;
export const webRandom: RandomBytes = (size) => globalThis.crypto.getRandomValues(new Uint8Array(size));
export const encode = (bytes: Uint8Array): string => base64urlnopad.encode(bytes);
export const decode = (text: string): Uint8Array => base64urlnopad.decode(text);
const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
const utf8Text = (value: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(value);
const tagged = (domain: string, ...values: unknown[]): Uint8Array => utf8(JSON.stringify([`magpie-mobile/${domain}/1`, ...values]));
export const envelopeAAD = (senderId: string, targetId: string) => tagged('envelope', senderId, targetId);
export const randomId = (random: RandomBytes = webRandom): string => encode(random(24));
export const randomSecret = (random: RandomBytes = webRandom): string => encode(random(32));
export const xPublicKey = (privateKey: string): string => encode(x25519.getPublicKey(decode(privateKey)));
export const signingPublicKey = (privateKey: string): string => encode(ed25519.getPublicKey(decode(privateKey)));
export const macIdForKey = (publicKey: string): string => encode(sha256(tagged('mac-id', publicKey)));

export function deriveSessionKey(privateKey: string, peerKey: string, macId: string, mobileId: string): Uint8Array {
  const shared = x25519.getSharedSecret(decode(privateKey), decode(peerKey));
  return sessionKeyFromShared(shared, macId, mobileId);
}

export function sessionKeyFromShared(shared: Uint8Array, macId: string, mobileId: string): Uint8Array {
  return hkdf(sha256, shared, undefined, tagged('session', macId, mobileId), 32);
}

export const relayClaimToken = (qrSecret: string): string => encode(sha256(tagged('claim-token', qrSecret)));
export const otpHash = (claimToken: string): string => encode(sha256(tagged('otp', claimToken)));
export const relayAccessHash = (accessToken: string): string => encode(sha256(tagged('relay-access', accessToken)));

type PairDevice = Pick<PairClaim, 'mobileId' | 'mobilePubKey' | 'deviceName'>;
// The relay sees only relayClaimToken(qrSecret). The proof stops it from authorizing its own public key.
export function pairProof(qrSecret: string, macId: string, device: PairDevice): string {
  return encode(hmac(sha256, decode(qrSecret), tagged('pair', macId, device.mobileId, device.mobilePubKey, device.deviceName)));
}
export function equalSecret(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function signRelayChallenge(privateKey: string, macId: string, nonce: string): string {
  return encode(ed25519.sign(tagged('relay-challenge', macId, nonce), decode(privateKey)));
}
export function verifyRelayChallenge(publicKey: string, macId: string, nonce: string, signature: string): boolean {
  try {
    return macIdForKey(publicKey) === macId && ed25519.verify(decode(signature), tagged('relay-challenge', macId, nonce), decode(publicKey), { zip215: false });
  } catch { return false; }
}

export function encrypt(key: Uint8Array, senderId: string, targetId: string, payload: unknown, random: RandomBytes = webRandom): EncryptedEnvelope {
  const iv = random(12);
  const ct = gcm(key, iv, envelopeAAD(senderId, targetId)).encrypt(utf8(JSON.stringify(payload)));
  // The padded codec uses the runtime's native base64 implementation when available.
  return envelopeSchema.parse({ v: 1, senderId, targetId, iv: encode(iv), ct: base64url.encode(ct).replace(/=+$/, '') });
}
export function decrypt(key: Uint8Array, envelope: EncryptedEnvelope, senderId: string, targetId: string): unknown {
  if (senderId !== envelope.senderId || targetId !== envelope.targetId) throw new Error('ID mismatch');
  if (envelope.ct.includes('=')) throw new Error('Expected unpadded ciphertext');
  const ciphertext = base64url.decode(envelope.ct.padEnd(Math.ceil(envelope.ct.length / 4) * 4, '='));
  const plaintext = gcm(key, decode(envelope.iv), envelopeAAD(senderId, targetId)).decrypt(ciphertext);
  return JSON.parse(utf8Text(plaintext));
}
