import type { ServerWebSocket } from 'bun';
import {
  MAX_ENVELOPE_BYTES, OTP_TTL, envelopeSchema, equalSecret, macAuthSchema, macControlSchema,
  mobileAuthSchema, otpHash, pairClaimSchema, randomId, relayAccessHash, transportId, verifyRelayChallenge,
} from '@magpie-mobile/protocol';
import type { EncryptedEnvelope, RelayControl } from '@magpie-mobile/protocol';
import type { KeyStatus, QuotaStore } from './quota';

type Socket = ServerWebSocket<Connection>;
type Connection = {
  macId: string;
  role: 'mac' | 'mobile';
  nonce: string;
  authTimer?: ReturnType<typeof setTimeout>;
  identityVerified?: boolean;
  room?: Room;
  mobileId?: string;
};
type Pending = { mobileId: string; finish: (welcome?: EncryptedEnvelope) => void };
type Room = {
  mac?: Socket;
  keyId?: string;
  blocked?: Exclude<KeyStatus, 'active'>;
  devices: Map<string, string>;
  mobiles: Map<string, Socket>;
  pending: Map<string, Pending>;
  otp?: { hash: string; expires: number };
};

const response = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failed = (status: number, error: string) => response({ ok: false, error }, status);
const send = (socket: Socket, packet: RelayControl | EncryptedEnvelope) => {
  return socket.readyState === 1 ? socket.send(JSON.stringify(packet)) : 0;
};

export function startRelay({ hostname = '127.0.0.1', port = 8787, quota }: { hostname?: string; port?: number; quota?: QuotaStore } = {}) {
  const rooms = new Map<string, Room>();
  const announced = new Map<string, { usedBytes: number; at: number }>();

  function publishQuota(keyId: string, force = false) {
    const value = quota?.get(keyId);
    if (!value) return;
    const previous = announced.get(keyId);
    if (!force && previous && value.usedBytes - previous.usedBytes < 1024 ** 2 && Date.now() - previous.at < 30_000) return;
    announced.set(keyId, { usedBytes: value.usedBytes, at: Date.now() });
    for (const room of rooms.values()) if (room.keyId === keyId && room.mac) {
      send(room.mac, { type: 'relay.quota', usedBytes: value.usedBytes, quotaBytes: value.quotaBytes });
    }
  }

  function closeKey(keyId: string, status: Exclude<KeyStatus, 'active'>) {
    const exhausted = status === 'exhausted';
    publishQuota(keyId, true);
    for (const room of rooms.values()) {
      if (room.keyId !== keyId || room.blocked) continue;
      room.blocked = status;
      room.otp = undefined;
      for (const pending of room.pending.values()) pending.finish();
      // Mark the whole room before close callbacks run, so ordinary presence cannot hide the reason.
      for (const socket of [...room.mobiles.values(), ...(room.mac ? [room.mac] : [])]) {
        if (exhausted) send(socket, { type: 'relay.quotaExceeded' });
        socket.close(exhausted ? 4008 : 4011, exhausted ? 'quota_exceeded' : 'key_revoked');
      }
    }
  }

  function available(room: Room): boolean {
    if (!quota || !room.keyId) return !room.blocked;
    const status = quota.get(room.keyId)?.status ?? 'revoked';
    if (status !== 'active') closeKey(room.keyId, status);
    return !room.blocked;
  }

  function forward(room: Room, target: Socket, frame: EncryptedEnvelope) {
    if (!available(room) || target.readyState !== 1) return;
    const packet = JSON.stringify(frame);
    // Bun returns >0 for sent, -1 for queued, and 0 for dropped. Count the outgoing frame once.
    if (target.send(packet) !== 0 && quota && room.keyId) {
      const value = quota.charge(room.keyId, Buffer.byteLength(packet, 'utf8'));
      if (value.status !== 'active') closeKey(room.keyId, value.status);
      else publishQuota(room.keyId);
    }
  }

  function revoke(room: Room, mobileId: string) {
    room.devices.delete(mobileId);
    const socket = room.mobiles.get(mobileId);
    if (!socket) return;
    room.mobiles.delete(mobileId);
    send(socket, { type: 'device.revoked' });
    socket.close(1000, 'unbound');
  }

  function readyMac(socket: Socket, keyId?: string) {
    const { macId } = socket.data;
    const room: Room = rooms.get(macId) ?? { devices: new Map(), mobiles: new Map(), pending: new Map() };
    const previous = room.mac;
    room.mac = socket;
    room.keyId = keyId;
    room.blocked = undefined;
    socket.data.room = room;
    rooms.set(macId, room);
    clearTimeout(socket.data.authTimer);
    previous?.close(1000, 'replaced');
    send(socket, { type: 'relay.authenticated' });
    if (keyId) publishQuota(keyId, true);
    for (const [mobileId, mobile] of room.mobiles) {
      send(mobile, { type: 'mac.presence', online: true });
      send(socket, { type: 'mobile.presence', mobileId, online: true });
    }
  }

  function authenticate(socket: Socket, msg: unknown) {
    const { macId, role, nonce } = socket.data;
    if (role === 'mac') {
      if (socket.data.identityVerified && quota) {
        const parsed = macControlSchema.safeParse(msg);
        const value = parsed.success && parsed.data.type === 'relay.useKey' ? quota.authenticate(parsed.data.key) : undefined;
        if (!value || value.status === 'revoked') { socket.close(4010, 'key_invalid'); return; }
        if (value.status === 'exhausted' || value.usedBytes >= value.quotaBytes) { socket.close(4008, 'quota_exceeded'); return; }
        readyMac(socket, value.keyId);
        return;
      }
      const parsed = macAuthSchema.safeParse(msg);
      if (!parsed.success || !verifyRelayChallenge(parsed.data.publicKey, macId, nonce, parsed.data.signature)) {
        socket.close(1008, 'authentication required');
        return;
      }
      if (quota) {
        socket.data.identityVerified = true;
        clearTimeout(socket.data.authTimer);
        socket.data.authTimer = setTimeout(() => socket.close(4009, 'key_required'), 8_000);
        send(socket, { type: 'relay.keyRequired' });
      } else readyMac(socket);
      return;
    }
    const parsed = mobileAuthSchema.safeParse(msg);
    const room = rooms.get(macId);
    if (!parsed.success || !room) { socket.close(1008, 'authentication required'); return; }
    if (!available(room)) {
      socket.close(room.blocked === 'exhausted' ? 4008 : 4011, room.blocked === 'exhausted' ? 'quota_exceeded' : 'key_revoked');
      return;
    }
    const { mobileId, accessToken } = parsed.data;
    const auth = room.devices.get(mobileId);
    if (!auth || !equalSecret(auth, relayAccessHash(accessToken))) {
      socket.close(1008, 'authentication required');
      return;
    }
    const previous = room.mobiles.get(mobileId);
    room.mobiles.set(mobileId, socket);
    socket.data.room = room;
    socket.data.mobileId = mobileId;
    clearTimeout(socket.data.authTimer);
    previous?.close(1000, 'replaced');
    send(socket, { type: 'relay.authenticated' });
    send(socket, { type: 'mac.presence', online: Boolean(room.mac) });
    if (room.mac) send(room.mac, { type: 'mobile.presence', mobileId, online: true });
  }

  async function claim(request: Request) {
    let body: unknown;
    try { body = await request.json(); } catch { return failed(400, 'INVALID_CLAIM'); }
    const parsed = pairClaimSchema.safeParse(body);
    if (!parsed.success) return failed(400, 'INVALID_CLAIM');
    const { macId, otp, mobileId, deviceName, mobilePubKey, proof } = parsed.data;
    const room = rooms.get(macId);
    if (!room?.mac || room.mac.readyState !== 1) return failed(503, 'MAC_OFFLINE');
    if (!available(room)) return failed(403, room.blocked === 'exhausted' ? 'QUOTA_EXCEEDED' : 'KEY_REVOKED');
    const current = room.otp;
    if (!current || current.expires <= Date.now() || !equalSecret(current.hash, otpHash(otp))) return failed(409, 'INVALID_OTP');
    if (room.devices.has(mobileId) || room.devices.size >= 100) return failed(409, 'PAIR_CONFLICT');
    room.otp = undefined;
    const claimId = randomId();
    const mac = room.mac;
    const welcome = await new Promise<EncryptedEnvelope | undefined>((resolve) => {
      const finish = (packet?: EncryptedEnvelope) => {
        clearTimeout(timer);
        room.pending.delete(claimId);
        resolve(packet);
      };
      const timer = setTimeout(finish, 8_000);
      room.pending.set(claimId, { mobileId, finish });
      send(mac, { type: 'pair.request', claimId, otpHash: current.hash, mobileId, deviceName, mobilePubKey, proof });
    });
    return welcome ? response({ accepted: true, encryptedWelcome: welcome }) : failed(409, 'PAIR_NOT_ACCEPTED');
  }

  const server = Bun.serve<Connection>({
    hostname, port, maxRequestBodySize: 4096,
    fetch(request, server) {
      const path = new URL(request.url).pathname;
      if (path === '/health' && request.method === 'GET') return response({ ok: true, service: 'magpie-mobile-relay' });
      if (path === '/pair/claim' && request.method === 'POST') return claim(request);
      const match = /^\/ws\/(mac|mobile)\/([A-Za-z0-9_-]+)$/.exec(path);
      if (match && request.method === 'GET' && transportId.safeParse(match[2]).success) {
        if (server.upgrade(request, { data: { role: match[1] === 'mac' ? 'mac' : 'mobile', macId: match[2]!, nonce: randomId() } })) return;
        return failed(426, 'UPGRADE_REQUIRED');
      }
      return failed(404, 'NOT_FOUND');
    },
    websocket: {
      maxPayloadLength: MAX_ENVELOPE_BYTES, backpressureLimit: MAX_ENVELOPE_BYTES * 2, closeOnBackpressureLimit: true,
      idleTimeout: 120, sendPings: true,
      open(socket) {
        socket.data.authTimer = setTimeout(() => socket.close(1008, 'authentication required'), 8_000);
        if (socket.data.role === 'mac') send(socket, { type: 'relay.challenge', nonce: socket.data.nonce });
      },
      message(socket, raw) {
        if (typeof raw !== 'string') { socket.close(1003, 'expected text'); return; }
        let msg: unknown;
        try { msg = JSON.parse(raw); } catch { socket.close(1003, 'expected JSON'); return; }
        const { macId, role, room, mobileId } = socket.data;
        if (!room) return authenticate(socket, msg);
        if (role === 'mac' ? room.mac !== socket : room.mobiles.get(mobileId!) !== socket) return;
        if (!available(room)) return;
        // The only data frames this service forwards are strictly shaped envelopes; it has no session keys.
        const frame = envelopeSchema.safeParse(msg);
        if (frame.success) {
          const { senderId, targetId } = frame.data;
          if (role === 'mac') {
            const target = senderId === macId ? room.mobiles.get(targetId) : undefined;
            if (target) forward(room, target, frame.data);
          } else if (senderId === mobileId && targetId === macId && room.mac) forward(room, room.mac, frame.data);
          return;
        }
        if (role !== 'mac') return;
        const parsed = macControlSchema.safeParse(msg);
        if (!parsed.success) return;
        const control = parsed.data;
        switch (control.type) {
          case 'mobile.authorizations': {
            const devices = new Map(control.devices.map(({ mobileId, authHash }) => [mobileId, authHash]));
            for (const [id, token] of room.devices) if (devices.get(id) !== token) revoke(room, id);
            room.devices = devices;
            break;
          }
          case 'mobile.revoke': revoke(room, control.mobileId); break;
          case 'pair.registerOtp': {
            const expires = Date.now() + OTP_TTL * 1000;
            room.otp = { hash: control.otpHash, expires };
            send(socket, { type: 'pair.otpRegistered', requestId: control.requestId, expiresAt: new Date(expires).toISOString() });
            break;
          }
          case 'pair.reject': room.pending.get(control.claimId)?.finish(); break;
          case 'pair.accept': {
            const pending = room.pending.get(control.claimId);
            if (pending?.mobileId !== control.mobileId || control.encryptedWelcome.senderId !== macId ||
                control.encryptedWelcome.targetId !== control.mobileId) return;
            room.devices.set(control.mobileId, control.authHash);
            pending.finish(control.encryptedWelcome);
            break;
          }
        }
      },
      close(socket) {
        const { macId, role, room, mobileId } = socket.data;
        clearTimeout(socket.data.authTimer);
        if (!room) return;
        if (role === 'mac' && room.mac === socket) {
          room.mac = undefined;
          room.otp = undefined;
          for (const pending of room.pending.values()) pending.finish();
          if (!room.blocked) for (const mobile of room.mobiles.values()) send(mobile, { type: 'mac.presence', online: false });
        } else if (role === 'mobile' && mobileId && room.mobiles.get(mobileId) === socket) {
          room.mobiles.delete(mobileId);
          if (room.mac && !room.blocked) send(room.mac, { type: 'mobile.presence', mobileId, online: false });
        }
        if (!room.mac && !room.mobiles.size && !room.blocked) rooms.delete(macId);
        quota?.flush();
      },
    },
  });
  const maintenance = quota ? setInterval(() => {
    const keyIds = [...rooms.values()].filter(room => !room.blocked).flatMap(room => room.keyId ? [room.keyId] : []);
    for (const value of quota.refreshStatuses(keyIds)) if (value.status !== 'active') closeKey(value.keyId, value.status);
    for (const keyId of new Set(keyIds)) publishQuota(keyId);
  }, 500) : undefined;
  const stop = server.stop.bind(server);
  server.stop = (closeActiveConnections?: boolean) => {
    clearInterval(maintenance);
    quota?.flush();
    return stop(closeActiveConnections);
  };
  return server;
}
