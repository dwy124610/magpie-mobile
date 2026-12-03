import { AESEncryptionKey, AESSealedData, aesDecryptAsync } from 'expo-crypto';
import { decode, envelopeAAD } from '@magpie-mobile/protocol';
import type { EncryptedEnvelope } from '@magpie-mobile/protocol';

const keys = new WeakMap<Uint8Array, Promise<AESEncryptionKey>>();

export async function nativeDecrypt(key: Uint8Array, frame: EncryptedEnvelope, senderId: string, targetId: string): Promise<unknown> {
  if (frame.senderId !== senderId || frame.targetId !== targetId) throw new Error('ID mismatch');
  // Both receive paths validate the full wire alphabet. Check the final unpadded bits before native decoding.
  const tail = frame.ct.length % 4;
  if (tail) decode(frame.ct.slice(-tail));
  const ct = frame.ct.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(frame.ct.length / 4) * 4, '=');
  const sealed = AESSealedData.fromParts(decode(frame.iv), ct, 16);
  let imported = keys.get(key);
  if (!imported) {
    imported = AESEncryptionKey.import(key);
    keys.set(key, imported);
  }
  const plaintext = await aesDecryptAsync(sealed, await imported, { additionalData: envelopeAAD(senderId, targetId) });
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}
