import type { ServerWebSocket } from 'bun';
import { setInterval } from 'node:timers';
import {
  MAX_ENVELOPE_BYTES, RELAY_KEY_CLOSE, UNLIMITED_RELAY_QUOTA, envelopeSchema, equalSecret, macAuthSchema, macControlSchema,
  mobileAuthSchema, otpHash, pairClaimSchema, randomId, relayAccessHash, transportId, verifyRelayChallenge, quotaPushPath,
} from '@magpie-mobile/protocol';
import type { EncryptedEnvelope, RelayControl } from '@magpie-mobile/protocol';
import type { QuotaDatabase } from './quota';
import type { QuotaPush } from './quotaPush';

type Socket = ServerWebSocket<Connection>;
type Connection = {
  macId: string;
  role: 'mac' | 'mobile';
  nonce: string;
  authTimer?: ReturnType<typeof setTimeout>;
  waitingForKey?: boolean;
  room?: Room;
  mobileId?: string;
};
type Pending = { mobileId: string; finish: (welcome?: EncryptedEnvelope) => void };
type Room = {
  mac?: Socket;
  devices: Map<string, string>;
  mobiles: Map<string, Socket>;
  pending: Map<string, Pending>;
  otp?: { hash: string; expires: number };
  usage?: KeyUsage;
};
type KeyEnd = 'quota_exceeded' | 'key_revoked';
type KeyUsage = {
  keyId: string;
  usedBytes: number;
  quotaBytes: number;
  flushed: number;
  reported: number;
  reportAt: number;
  rooms: Set<Room>;
  ended?: KeyEnd;
};
const mib = 1024 ** 2;

const response = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const failed = (status: number, error: string) => response({ ok: false, error }, status);
const send = (socket: Socket, packet: RelayControl | EncryptedEnvelope) => {
  if (socket.readyState === 1) socket.send(JSON.stringify(packet));
};

export function startRelay({ hostname = '127.0.0.1', port = 8787, quota, quotaPush }: {
  hostname?: string; port?: number; quota?: QuotaDatabase; quotaPush?: QuotaPush;
} = {}) {
  const rooms = new Map<string, Room>();
  const usageById = new Map<string, KeyUsage>();

  function flush(usage: KeyUsage) {
    if (usage.usedBytes === usage.flushed) return;
    quota!.flush(usage.keyId, usage.usedBytes);
    usage.flushed = usage.usedBytes;
  }

  function closeForKey(socket: Socket, reason: keyof typeof RELAY_KEY_CLOSE) {
    socket.close(RELAY_KEY_CLOSE[reason], reason);
  }

  function endKey(usage: KeyUsage, reason: KeyEnd) {
    usage.ended = reason;
    flush(usage);
    for (const { mac, mobiles } of usage.rooms) {
      if (mac) {
        if (reason === 'quota_exceeded') send(mac, { type: 'relay.quotaExceeded' });
        closeForKey(mac, reason);
      }
      for (const mobile of mobiles.values()) closeForKey(mobile, reason);
    }
  }

  function quotaFrame({ usedBytes, quotaBytes }: KeyUsage): RelayControl {
    return { type: 'relay.quota', usedBytes, quotaBytes };
  }

  function report(usage: KeyUsage) {
    usage.reported = usage.usedBytes;
    usage.reportAt = Date.now() + 30_000;
    for (const { mac } of usage.rooms) if (mac) send(mac, quotaFrame(usage));
  }

  function updateUsage(room: Room, next?: KeyUsage) {
    const previous = room.usage;
    if (previous === next) return;
    if (previous) {
      flush(previous);
      previous.rooms.delete(room);
      if (!previous.rooms.size) usageById.delete(previous.keyId);
    }
    room.usage = next;
    next?.rooms.add(room);
  }

  function forward(room: Room, socket: Socket, envelope: EncryptedEnvelope) {
    const usage = room.usage;
    if (usage?.ended || socket.readyState !== 1) return;
    const message = JSON.stringify(envelope);
    if (socket.send(message) === 0 || !usage) return;
    usage.usedBytes += Buffer.byteLength(message);
    if (usage.quotaBytes !== UNLIMITED_RELAY_QUOTA && usage.usedBytes >= usage.quotaBytes) return endKey(usage, 'quota_exceeded');
    if (usage.usedBytes - usage.flushed >= mib) flush(usage);
    if (usage.usedBytes - usage.reported >= mib) report(usage);
  }

  function revoke(room: Room, mobileId: string) {
    room.devices.delete(mobileId);
    const socket = room.mobiles.get(mobileId);
    if (!socket) return;
    room.mobiles.delete(mobileId);
    send(socket, { type: 'device.revoked' });
    socket.close(1000, 'unbound');
  }

  function acceptMac(socket: Socket, usage?: KeyUsage) {
    const { macId } = socket.data;
    const room: Room = rooms.get(macId) ?? { devices: new Map(), mobiles: new Map(), pending: new Map() };
    const previous = room.mac;
    updateUsage(room, usage);
    room.mac = socket;
    room.otp = undefined;
    for (const pending of room.pending.values()) pending.finish();
    socket.data.room = room;
    rooms.set(macId, room);
    clearTimeout(socket.data.authTimer);
    previous?.close(1000, 'replaced');
    send(socket, { type: 'relay.authenticated' });
    if (usage) send(socket, quotaFrame(usage));
    for (const [mobileId, mobile] of room.mobiles) {
      send(mobile, { type: 'mac.presence', online: true });
      send(socket, { type: 'mobile.presence', mobileId, online: true });
    }
  }

  function acceptKey(socket: Socket, msg: unknown) {
    const control = macControlSchema.safeParse(msg);
    if (!control.success) {
      if (msg && typeof msg === 'object' && 'type' in msg && msg.type === 'relay.useKey') closeForKey(socket, 'key_invalid');
      return;
    }
    if (control.data.type !== 'relay.useKey') return;
    const key = quota!.lookup(control.data.key);
    if (!key || key.status === 'revoked') return closeForKey(socket, 'key_invalid');
    if (key.quotaBytes !== UNLIMITED_RELAY_QUOTA && key.usedBytes >= key.quotaBytes) return closeForKey(socket, 'quota_exceeded');
    const usage = usageById.get(key.keyId) ?? {
      ...key, flushed: key.usedBytes, reported: key.usedBytes, reportAt: Date.now() + 30_000, rooms: new Set<Room>(),
    };
    if (usage.ended) return closeForKey(socket, usage.ended);
    usageById.set(key.keyId, usage);
    acceptMac(socket, usage);
  }

  function authenticate(socket: Socket, msg: unknown) {
    const { macId, role, nonce } = socket.data;
    if (role === 'mac') {
      if (socket.data.waitingForKey) return acceptKey(socket, msg);
      const parsed = macAuthSchema.safeParse(msg);
      if (!parsed.success || !verifyRelayChallenge(parsed.data.publicKey, macId, nonce, parsed.data.signature)) {
        socket.close(1008, 'authentication required');
        return;
      }
      if (!quota) return acceptMac(socket);
      socket.data.waitingForKey = true;
      clearTimeout(socket.data.authTimer);
      socket.data.authTimer = setTimeout(() => closeForKey(socket, 'key_required'), 8_000);
      send(socket, { type: 'relay.keyRequired' });
      return;
    }
    const parsed = mobileAuthSchema.safeParse(msg);
    const room = rooms.get(macId);
    if (!parsed.success || !room) { socket.close(1008, 'authentication required'); return; }
    const { mobileId, accessToken } = parsed.data;
    const auth = room.devices.get(mobileId);
    if (!auth || !equalSecret(auth, relayAccessHash(accessToken))) {
      socket.close(1008, 'authentication required');
      return;
    }
    if (room.usage?.ended) return closeForKey(socket, room.usage.ended);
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
    if (!room?.mac || room.mac.readyState !== 1 || room.usage?.ended) return failed(503, 'MAC_OFFLINE');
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
      if (quotaPush && path.startsWith(quotaPushPath)) return quotaPush.request(path.slice(quotaPushPath.length), request)
        .catch(() => failed(503, 'PUSH_UNAVAILABLE'));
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
        if (role !== 'mac' || room.usage?.ended) return;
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
            const expires = Date.now() + control.ttlSec * 1000;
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
          if (!room.usage?.ended) for (const mobile of room.mobiles.values()) send(mobile, { type: 'mac.presence', online: false });
        } else if (role === 'mobile' && mobileId && room.mobiles.get(mobileId) === socket) {
          room.mobiles.delete(mobileId);
          if (room.mac) send(room.mac, { type: 'mobile.presence', mobileId, online: false });
        }
        if (room.usage) flush(room.usage);
        if (!room.mac && !room.mobiles.size) {
          updateUsage(room);
          rooms.delete(macId);
        }
      },
    },
  });
  let nextFlush = Date.now() + 2_000;
  const quotaTimer = quota && setInterval(() => {
    const now = Date.now();
    for (const usage of usageById.values()) {
      if (usage.ended) continue;
      if (quota.status(usage.keyId) !== 'active') endKey(usage, 'key_revoked');
      else {
        if (now >= nextFlush) flush(usage);
        if (now >= usage.reportAt) report(usage);
      }
    }
    if (now >= nextFlush) nextFlush = now + 2_000;
  }, 1_000);
  return {
    hostname: server.hostname,
    port: server.port,
    async stop(closeActiveConnections?: boolean) {
      clearInterval(quotaTimer);
      for (const usage of usageById.values()) flush(usage);
      await server.stop(closeActiveConnections);
    },
  };
}
