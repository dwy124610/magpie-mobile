import { expect, test } from 'bun:test';
import {
  OTP_TTL, macIdForKey, otpHash, randomId, randomSecret, signRelayChallenge, signingPublicKey,
} from '@magpie-mobile/protocol';
import { probeRelay } from '../../../scripts/relay-probe';
import { startRelay } from './server';

test('pairs, authenticates both sockets, relays encrypted RPC and unbinds', async () => {
  const service = startRelay({ port: 0 });
  try { await probeRelay(`ws://127.0.0.1:${service.port}`); }
  finally { await service.stop(true); }
}, 15_000);

test('registers 5-minute OTPs and honors legacy 60-second TTL requests', async () => {
  const service = startRelay({ port: 0 });
  const signingKey = randomSecret();
  const publicKey = signingPublicKey(signingKey);
  const macId = macIdForKey(publicKey);
  const ws = new WebSocket(`ws://127.0.0.1:${service.port}/ws/mac/${macId}`);
  const inbox: Record<string, unknown>[] = [];
  const nextMessage = (predicate: (msg: Record<string, unknown>) => boolean) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const existingIndex = inbox.findIndex(predicate);
    if (existingIndex >= 0) return resolve(inbox.splice(existingIndex, 1)[0]!);
    const deadline = setTimeout(() => reject(new Error('Timed out waiting for relay message')), 4_000);
    const poll = setInterval(() => {
      const index = inbox.findIndex(predicate);
      if (index < 0) return;
      clearTimeout(deadline);
      clearInterval(poll);
      resolve(inbox.splice(index, 1)[0]!);
    }, 10);
  });
  ws.onmessage = ({ data }) => { inbox.push(JSON.parse(String(data)) as Record<string, unknown>); };
  try {
    const challenge = await nextMessage(msg => msg.type === 'relay.challenge');
    ws.send(JSON.stringify({
      type: 'mac.authenticate',
      publicKey,
      signature: signRelayChallenge(signingKey, macId, String(challenge.nonce)),
    }));
    await nextMessage(msg => msg.type === 'relay.authenticated');

    for (const ttlSec of [OTP_TTL, 60]) {
      const requestId = randomId();
      const before = Date.now();
      ws.send(JSON.stringify({ type: 'pair.registerOtp', otpHash: otpHash(randomSecret()), ttlSec, requestId }));
      const registered = await nextMessage(msg => msg.type === 'pair.otpRegistered' && msg.requestId === requestId);
      const after = Date.now();
      const expiresAt = Date.parse(String(registered.expiresAt));
      expect(expiresAt).toBeGreaterThanOrEqual(before + ttlSec * 1000 - 1000);
      expect(expiresAt).toBeLessThanOrEqual(after + ttlSec * 1000 + 1000);
    }
  } finally {
    ws.close();
    await service.stop(true);
  }
}, 10_000);
