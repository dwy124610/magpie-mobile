import { requireNativeModule } from 'expo';
import { Platform } from 'react-native';
import { decode, deriveSessionKey as portableSessionKey, encode, sessionKeyFromShared, xPublicKey as portablePublicKey } from '@magpie-mobile/protocol';

type X25519 = { multiply(scalar: Uint8Array, point: Uint8Array): Promise<Uint8Array> };
const native = Number(Platform.Version) >= 33 ? requireNativeModule<X25519>('MagpieX25519') : null;
const basePoint = new Uint8Array(32);
basePoint[0] = 9;

export async function xPublicKey(privateKey: string): Promise<string> {
  if (!native) return portablePublicKey(privateKey);
  return encode(await native.multiply(decode(privateKey), basePoint));
}

export async function deriveSessionKey(privateKey: string, peerKey: string, macId: string, mobileId: string): Promise<Uint8Array> {
  if (!native) return portableSessionKey(privateKey, peerKey, macId, mobileId);
  const shared = await native.multiply(decode(privateKey), decode(peerKey));
  try { return sessionKeyFromShared(shared, macId, mobileId); }
  finally { shared.fill(0); }
}
