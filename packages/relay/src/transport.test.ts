import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  encrypt, macIdForKey, otpHash, randomId, randomSecret, relayAccessHash, signingPublicKey, signRelayChallenge, xPublicKey,
} from '@magpie-mobile/protocol';
import { QuotaStore } from './quota';
import { startRelay } from './server';

type Peer = { socket: WebSocket; packets: Record<string, unknown>[]; code?: number; closedAt?: number };
async function until(check: () => boolean, message: string) {
  const deadline = Date.now() + 3_000;
  while (!check() && Date.now() < deadline) await Bun.sleep(10);
  if (!check()) throw new Error(message);
}
function peer(url: string, onPacket?: (packet: Record<string, unknown>) => void): Peer {
  const socket = new WebSocket(url);
  const result: Peer = { socket, packets: [] };
  socket.onmessage = event => {
    const packet = JSON.parse(String(event.data));
    result.packets.push(packet);
    onPacket?.(packet);
  };
  socket.onclose = event => { result.code = event.code; result.closedAt = Date.now(); };
  return result;
}
function macPeer(relay: string, key?: string) {
  const signingKey = randomSecret();
  const publicKey = signingPublicKey(signingKey);
  const macId = macIdForKey(publicKey);
  const connection = peer(`${relay}/ws/mac/${macId}`, packet => {
    if (packet.type === 'relay.challenge') connection.socket.send(JSON.stringify({
      type: 'mac.authenticate', publicKey, signature: signRelayChallenge(signingKey, macId, packet.nonce as string),
    }));
    if (packet.type === 'relay.keyRequired' && key) connection.socket.send(JSON.stringify({ type: 'relay.useKey', key }));
  });
  return { ...connection, connection, macId };
}
async function mobilePeer(relay: string, macId: string, mobileId: string, accessToken: string) {
  const connection = peer(`${relay}/ws/mobile/${macId}`);
  connection.socket.onopen = () => connection.socket.send(JSON.stringify({ type: 'mobile.authenticate', mobileId, accessToken }));
  await until(() => connection.packets.some(packet => packet.type === 'relay.authenticated'), 'Mobile authentication did not finish');
  return connection;
}
async function authorize(relay: string, mac: ReturnType<typeof macPeer>) {
  await until(() => mac.packets.some(packet => packet.type === 'relay.authenticated'), 'Mac authentication did not finish');
  const mobileId = randomId();
  const accessToken = randomSecret();
  mac.socket.send(JSON.stringify({ type: 'mobile.authorizations', devices: [{ mobileId, authHash: relayAccessHash(accessToken) }] }));
  const requestId = randomId();
  mac.socket.send(JSON.stringify({ type: 'pair.registerOtp', otpHash: otpHash(randomSecret()), ttlSec: 60, requestId }));
  await until(() => mac.packets.some(packet => packet.type === 'pair.otpRegistered' && packet.requestId === requestId), 'Authorization barrier did not finish');
  return { mobileId, phone: await mobilePeer(relay, mac.macId, mobileId, accessToken) };
}

test('KEY readiness gates pairing; welcome and control frames are free, outgoing encrypted frames are counted once', async () => {
  const quota = new QuotaStore(':memory:');
  const created = quota.create(1024 ** 2);
  const server = startRelay({ port: 0, quota });
  const relay = `ws://127.0.0.1:${server.port}`;
  const mac = macPeer(relay);
  let phone: Peer | undefined;
  try {
    await until(() => mac.packets.some(packet => packet.type === 'relay.keyRequired'), 'KEY was not requested');
    expect(mac.packets.some(packet => packet.type === 'relay.authenticated')).toBe(false);
    const mobileId = randomId(), otp = randomSecret(), accessToken = randomSecret();
    const claimBody = { macId: mac.macId, mobileId, otp, deviceName: '测试手机', mobilePubKey: xPublicKey(randomSecret()), proof: randomSecret() };
    expect((await fetch(`${relay.replace('ws:', 'http:')}/pair/claim`, { method: 'POST', body: JSON.stringify(claimBody) })).status).toBe(503);
    mac.socket.send(JSON.stringify({ type: 'relay.useKey', key: created.key }));
    await until(() => mac.packets.some(packet => packet.type === 'relay.quota'), 'Quota snapshot was not received');
    expect(mac.packets.filter(packet => packet.type === 'relay.authenticated')).toHaveLength(1);
    mac.socket.send(JSON.stringify({ type: 'pair.registerOtp', otpHash: otpHash(otp), ttlSec: 60, requestId: randomId() }));
    await until(() => mac.packets.some(packet => packet.type === 'pair.otpRegistered'), 'OTP not registered');
    const claim = fetch(`${relay.replace('ws:', 'http:')}/pair/claim`, { method: 'POST', body: JSON.stringify(claimBody) });
    await until(() => mac.packets.some(packet => packet.type === 'pair.request'), 'Pair request was not relayed');
    const request = mac.packets.find(packet => packet.type === 'pair.request')!;
    const sessionKey = crypto.getRandomValues(new Uint8Array(32));
    const welcome = encrypt(sessionKey, mac.macId, mobileId, { accessToken, welcome: '欢迎' });
    mac.socket.send(JSON.stringify({ type: 'pair.accept', mobileId, claimId: request.claimId, authHash: relayAccessHash(accessToken), encryptedWelcome: welcome }));
    expect((await claim).status).toBe(200);
    phone = await mobilePeer(relay, mac.macId, mobileId, accessToken);
    expect(quota.get(created.record.keyId)?.usedBytes).toBe(0);
    const outbound = encrypt(sessionKey, mobileId, mac.macId, { text: '手机到 Mac' });
    phone.socket.send(JSON.stringify(outbound, null, 2));
    const firstBytes = Buffer.byteLength(JSON.stringify(outbound));
    await until(() => quota.get(created.record.keyId)?.usedBytes === firstBytes, 'Upstream envelope not counted');
    const inbound = encrypt(sessionKey, mac.macId, mobileId, { text: 'Mac 到手机' });
    mac.socket.send(JSON.stringify(inbound));
    const total = firstBytes + Buffer.byteLength(JSON.stringify(inbound));
    await until(() => quota.get(created.record.keyId)?.usedBytes === total, 'Downstream envelope not counted');
    expect(phone.packets.some(packet => packet.ct === inbound.ct)).toBe(true);
    quota.flush();
    expect(quota.list()[0]?.usedBytes).toBe(total);
  } finally {
    phone?.socket.close(); mac.socket.close(); await server.stop(true); quota.close();
  }
});

test('one complete frame exhausts the shared KEY and closes every Mac and phone with 4008', async () => {
  const quota = new QuotaStore(':memory:');
  const created = quota.create(1000);
  const server = startRelay({ port: 0, quota });
  const relay = `ws://127.0.0.1:${server.port}`;
  const first = macPeer(relay, created.key), second = macPeer(relay, created.key);
  const peers: Peer[] = [first.connection, second.connection];
  try {
    const one = await authorize(relay, first), two = await authorize(relay, second);
    peers.push(one.phone, two.phone);
    const frame = encrypt(crypto.getRandomValues(new Uint8Array(32)), one.mobileId, first.macId, { text: 'x'.repeat(1000) });
    one.phone.socket.send(JSON.stringify(frame));
    await until(() => peers.every(connection => connection.code === 4008), 'Shared KEY sockets were not closed for quota');
    expect(quota.list()[0]?.usedBytes).toBe(Buffer.byteLength(JSON.stringify(frame)));
    expect(quota.list()[0]?.status).toBe('exhausted');
    for (const connection of peers) expect(connection.packets.some(packet => packet.type === 'relay.quotaExceeded')).toBe(true);
    const exhausted = macPeer(relay, created.key);
    peers.push(exhausted.connection);
    await until(() => exhausted.connection.code === 4008, 'Exhausted KEY authenticated again');
  } finally {
    for (const connection of peers) connection.socket.close();
    await server.stop(true); quota.close();
  }
});

test('independent CLI creates, lists and revokes an idle connected KEY within one second', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-relay-cli-'));
  const path = join(dir, 'quota.sqlite');
  const invoke = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'cli.ts'), 'key', ...args], {
      env: { ...process.env, MAGPIE_RELAY_QUOTA_DB: path, MAGPIE_RELAY_REQUIRE_KEY: '0' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code) throw new Error(`CLI failed: ${err}`);
    return { out, err };
  };
  let quota: QuotaStore | undefined;
  let server: ReturnType<typeof startRelay> | undefined;
  const peers: Peer[] = [];
  try {
    const created = await invoke('create', '--quota', '10MiB', '--label', 'CLI lifecycle');
    const key = created.out.trim();
    expect(key.startsWith('mmk_')).toBe(true);
    expect(created.out.trim().split('\n')).toHaveLength(1);
    expect(created.err.includes(key)).toBe(false);
    const listed = await invoke('list');
    const [record] = JSON.parse(listed.out) as { keyId: string; quotaBytes: number }[];
    expect(record?.quotaBytes).toBe(10 * 1024 ** 2);
    expect(listed.out.includes(key)).toBe(false);
    quota = new QuotaStore(path);
    server = startRelay({ port: 0, quota });
    const relay = `ws://127.0.0.1:${server.port}`;
    const mac = macPeer(relay, key);
    peers.push(mac.connection);
    const { phone } = await authorize(relay, mac);
    peers.push(phone);
    const began = Date.now();
    await invoke('revoke', record!.keyId);
    await until(() => peers.every(connection => connection.code === 4011), 'Revocation did not close idle sockets');
    expect(Math.max(...peers.map(connection => connection.closedAt!)) - began).toBeLessThanOrEqual(1000);
    expect(JSON.parse((await invoke('list')).out)[0].status).toBe('revoked');
  } finally {
    for (const connection of peers) connection.socket.close();
    await server?.stop(true); quota?.close(); rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);
