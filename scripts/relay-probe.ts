import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  channelReadySchema, decrypt, deriveSessionKey, encrypt, envelopeSchema, normalizeRelay, pairAcceptedSchema,
  pairProof, pairWelcomeSchema, parsePairUri, randomId, randomSecret, relayClaimToken, relayHttp, rpcReplySchema, xPublicKey,
} from '@magpie-mobile/protocol';
import type { MagpieStateSnapshot, UsageAggregateBucket } from '@magpie-mobile/protocol';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { IdentityStore } from '../packages/plugin/src/identity';

function expect(condition: unknown, msg: string): asserts condition {
  if (!condition) throw new Error(msg);
}
async function until(check: () => boolean, label: string) {
  const limit = Date.now() + 7_000;
  while (!check() && Date.now() < limit) await Bun.sleep(30);
  expect(check(), label);
}

export function probeSnapshot(macInfo: MagpieStateSnapshot['macInfo'], revision: number): MagpieStateSnapshot {
  const empty: UsageAggregateBucket = { calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, byModel: [], byAgent: [] };
  return { schemaVersion: 1, revision, capturedAt: new Date().toISOString(), macInfo, agents: [], profiles: [],
    recentSessions: [], seatHealth: [], quotas: [], providers: [], routingGroups: [], groupTemplates: [], providerPresets: [],
    usage: { today: empty, '7d': { ...empty, dailyBars: [] }, '30d': { ...empty, dailyBars: [] } } };
}

// An online endpoint probe with ephemeral test data only. It never opens the user's Magpie HOME or calls any vendor.
export async function probeRelay(value: string) {
  const relay = normalizeRelay(value);
  const http = relayHttp(relay);
  const health = await fetch(`${http}/health`, { signal: AbortSignal.timeout(7_000) });
  expect(health.ok && (await health.json() as { service?: string }).service === 'magpie-mobile-relay', 'Relay health check failed');
  const folder = mkdtempSync(join(tmpdir(), 'magpie-relay-probe-'));
  const disk = new IdentityStore(folder);
  const mac = { macId: disk.current.macId, hostname: 'Relay Probe', magpieVersion: '1.0', gatewayPort: 3425 };
  let traceReads = 0;
  const bridge = new MobileBridge(relay, mac, disk, {
    async collect(info, revision) { return probeSnapshot(info, revision); },
    async traces() { traceReads++; return { inFlightCount: 0, items: [] }; },
    async execute() { return {}; },
  });
  let socket: WebSocket | undefined;
  try {
    bridge.start();
    await until(() => bridge.status().connected, 'Mac websocket handshake failed');
    const pair = parsePairUri((await bridge.createPairing()).uri);
    const mobileKey = randomSecret();
    const mobile = { mobileId: randomId(), deviceName: 'Relay Smoke', mobilePubKey: xPublicKey(mobileKey) };
    const key = deriveSessionKey(mobileKey, pair.pub, pair.macId, mobile.mobileId);
    const claimed = await fetch(`${http}/pair/claim`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...mobile, macId: pair.macId, otp: relayClaimToken(pair.otp), proof: pairProof(pair.otp, pair.macId, mobile) }), signal: AbortSignal.timeout(8_500) });
    expect(claimed.ok, 'Pair claim failed');
    const { encryptedWelcome } = pairAcceptedSchema.parse(await claimed.json());
    const { accessToken, snapshot } = pairWelcomeSchema.parse(decrypt(key, encryptedWelcome, pair.macId, mobile.mobileId));
    expect(snapshot.macInfo.hostname === 'Relay Probe', 'Wrong decrypted welcome');
    socket = new WebSocket(`${relay}/ws/mobile/${pair.macId}`);
    const ws = socket;
    const request = randomId();
    const nonce = randomId();
    let channel = '';
    let seq = 0;
    let result: unknown;
    const send = (body: object) => ws.send(JSON.stringify(encrypt(key, mobile.mobileId, pair.macId, body)));
    const call = (method: string, params: object) => send({ kind: 'call', id: randomId(), channel, seq: ++seq, method, params });
    ws.onopen = () => ws.send(JSON.stringify({ type: 'mobile.authenticate', mobileId: mobile.mobileId, accessToken }));
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(String(data));
      if (msg.type === 'mac.presence' && msg.online) send({ kind: 'hello', nonce });
      const envelope = envelopeSchema.safeParse(msg);
      if (!envelope.success) return;
      const payload = decrypt(key, envelope.data, pair.macId, mobile.mobileId);
      const ready = channelReadySchema.safeParse(payload);
      if (ready.success && ready.data.nonce === nonce) {
        channel = ready.data.channel;
        send({ kind: 'call', id: request, channel, seq: ++seq, method: 'state.getNow', params: {} });
      }
      const reply = rpcReplySchema.safeParse(payload);
      if (reply.success && reply.data.id === request && 'result' in reply.data) result = reply.data.result.snapshot?.macInfo.hostname;
    };
    await until(() => result === 'Relay Probe', 'Encrypted RPC round trip failed');
    call('trace.subscribe', {});
    await until(() => traceReads > 0, 'Trace subscription did not start');
    call('trace.unsubscribe', {});
    call('device.unbindSelf', { mobileId: mobile.mobileId });
    await until(() => disk.current.pairedMobiles.length === 0, 'Unbind did not clear authorization');
  } finally {
    socket?.close();
    bridge.stop();
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await probeRelay(process.env.RELAY_URL || 'wss://magpie.dwy520ryj.xin');
  console.log('OK: HTTPS health, OTP pairing, encrypted WebSocket RPC, trace subscription and unbind');
}
