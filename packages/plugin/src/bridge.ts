import { dirname, join } from 'node:path';
import {
  OTP_TTL, channelHelloSchema, createPairUri, decrypt, deriveSessionKey, encrypt, envelopeSchema, equalSecret,
  isBotAction, otpHash, pairProof, parseAction, randomId, randomSecret, relayAccessHash, relayClaimToken, relayControlSchema,
  rpcCallSchema, signingPublicKey, signRelayChallenge, snapshotSchema, traceBatchSchema, xPublicKey,
} from '@magpie-mobile/protocol';
import type { BotAction, BotChatEvent, BotEvent, EncryptedEnvelope, Event, MagpieStateSnapshot, RelayControl, RpcErrorCode, RpcResult, TraceBatch } from '@magpie-mobile/protocol';
import { BotService } from './bot/service';
import { snapshotUpdate } from './stateUpdate';
import { Serial } from './atomic';
import { HostError } from './hostContract';
import type { MagpieHost } from './hostContract';
import type { IdentityStore } from './identity';

type Pairing = { uri: string; expiresAt: string };
type TraceSample = { inFlightCount: number; rows: Map<string, string> };
type Peer = { channel: string; key: Uint8Array; inbound: number; outbound: number; lastTrace?: TraceSample; bot?: boolean; chat?: boolean };
const stopped = new HostError('UNAVAILABLE', 'Mac 未连接加密中继');
const fallback: { code: RpcErrorCode; message: string } = { code: 'HOST_ERROR', message: '本机 Magpie 未完成操作，请稍后再试' };

export class MobileBridge {
  private socket?: WebSocket;
  private connected = false;
  private running = false;
  private reconnect?: ReturnType<typeof setTimeout>;
  private snapshotTimer?: ReturnType<typeof setInterval>;
  private traceTimer?: ReturnType<typeof setInterval>;
  private traceLoading = false;
  private readonly peers = new Map<string, Peer>();
  private readonly seen = new Map<string, { online: boolean; lastSeenAt: string }>();
  private readonly subscriptions = new Set<string>();
  private readonly serial = new Serial();
  private readonly samples = new Serial();
  private readonly bot?: BotService;
  private state?: MagpieStateSnapshot;
  private invitation?: { requestId: string; secret: string; hash: string; expires: number };
  private waitingOtp?: { requestId: string; finish: (expiresAt?: string) => void };
  private sampling = false;
  private issue = '';

  constructor(readonly relay: string, readonly mac: MagpieStateSnapshot['macInfo'],
    private readonly disk: IdentityStore, private readonly host: MagpieHost, private readonly relayProxy?: string) {
    if (host.bot) try {
      this.bot = new BotService({
        path: join(dirname(disk.path), 'mobile-bot-state.json'),
        host: { ...host, bot: host.bot },
        current: () => this.state,
        online: () => this.peers.size > 0,
        sample: () => this.refresh(),
        event: event => this.botEvent(event),
        chatEvent: event => this.chatEvent(event),
        notify: () => {
          if (process.platform === 'darwin') {
            Bun.spawn(['/usr/bin/osascript', '-e', 'display notification "有账号需要处理，请打开管家查看。" with title "Magpie Mobile"'],
              { stdout: 'ignore', stderr: 'ignore' }).unref();
          }
        },
        report: issue => { this.issue = issue; },
      });
    } catch { this.issue = '本机管家数据无法读取'; }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.bot?.start();
    this.connect();
  }
  stop() {
    this.running = false;
    this.bot?.stop();
    clearTimeout(this.reconnect);
    this.socket?.close();
    this.disconnected();
  }
  status() {
    return { connected: this.connected, hostname: this.mac.hostname, relay: new URL(this.relay).hostname, issue: this.issue,
      devices: this.disk.current.pairedMobiles.map(({ mobileId, deviceName, pairedAt }) => ({ mobileId, deviceName,
        ...(this.seen.get(mobileId) ?? { online: false, lastSeenAt: pairedAt }) })) };
  }
  createPairing(): Promise<Pairing> {
    return this.serial.run(async () => {
      if (!this.connected) throw stopped;
      const secret = randomSecret();
      const registration = { requestId: randomId(), secret, hash: otpHash(relayClaimToken(secret)), expires: Date.now() + OTP_TTL * 1_000 };
      this.invitation = registration;
      const expiresAt = await new Promise<string>((resolve, reject) => {
        const finish = (value?: string) => {
          clearTimeout(timer);
          this.waitingOtp = undefined;
          if (value) resolve(value); else reject(stopped);
        };
        const timer = setTimeout(finish, 4_000);
        this.waitingOtp = { requestId: registration.requestId, finish };
        this.send({ type: 'pair.registerOtp', ttlSec: OTP_TTL, requestId: registration.requestId, otpHash: registration.hash });
      });
      return { uri: createPairUri({ v: 1, relay: this.relay, macId: this.mac.macId, otp: secret,
        pub: xPublicKey(this.disk.current.exchangeKey), name: this.mac.hostname }), expiresAt };
    });
  }
  unbind(macDeviceId: string): Promise<void> {
    return this.serial.run(() => {
      if (!this.disk.current.pairedMobiles.some(({ mobileId }) => mobileId === macDeviceId)) throw new HostError('NOT_FOUND', '设备已经解绑');
      this.disk.remove(macDeviceId);
      this.event(macDeviceId, { method: 'device.unbound', params: {} });
      this.revoke(macDeviceId);
    });
  }
  requestBot(action: BotAction, requestId?: string, owner?: string): Promise<RpcResult> {
    if (!this.bot) return Promise.reject(new HostError('UNAVAILABLE', '本机管家不可用，请在 Mac 上检查插件和状态文件'));
    return this.bot.request(action, requestId, owner);
  }

  private chatEvent(event: BotChatEvent) {
    for (const [mobileId, peer] of this.peers) if (peer.chat) this.event(mobileId, { method: 'bot.chat.event', params: event });
  }

  private botEvent(event: BotEvent) {
    for (const [mobileId, peer] of this.peers) if (peer.bot) this.event(mobileId, { method: 'bot.event', params: event });
    if (!this.state || JSON.stringify(this.state.botSummary) === JSON.stringify(event.summary)) return;
    const revision = this.state.revision + 1;
    this.state = { ...this.state, botSummary: event.summary, revision };
    for (const mobileId of this.peers.keys()) this.event(mobileId, {
      method: 'state.sync', params: { patch: { botSummary: event.summary }, revision },
    });
  }

  private connect() {
    if (!this.running) return;
    const endpoint = `${this.relay}/ws/mac/${this.mac.macId}`;
    // Bun supports CONNECT options beyond the standard WebSocket constructor.
    const RelaySocket = WebSocket as typeof WebSocket & { new (url: string, options: Bun.WebSocketOptions): WebSocket };
    const socket = this.relayProxy ? new RelaySocket(endpoint, { proxy: this.relayProxy }) : new RelaySocket(endpoint);
    this.socket = socket;
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket || typeof data !== 'string') return;
      try { this.receive(JSON.parse(data)); } catch { /* Ignore malformed relay traffic. */ }
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.disconnected();
      if (this.running) this.reconnect = setTimeout(() => this.connect(), 750);
    };
  }
  private disconnected() {
    this.connected = false;
    this.invitation = undefined;
    this.waitingOtp?.finish();
    for (const [mobileId, seen] of this.seen) {
      if (seen.online) this.seen.set(mobileId, { online: false, lastSeenAt: new Date().toISOString() });
    }
    this.peers.clear();
    this.subscriptions.clear();
    this.updateTimers();
  }
  private send(packet: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(packet));
  }
  private receive(message: unknown) {
    const wire = relayControlSchema.safeParse(message);
    if (wire.success) return this.handleControl(wire.data);
    const envelope = envelopeSchema.safeParse(message);
    if (envelope.success) this.handleEnvelope(envelope.data);
  }
  private handleControl(control: RelayControl) {
    switch (control.type) {
      case 'relay.challenge': {
        const { signingKey, macId } = this.disk.current;
        this.send({ type: 'mac.authenticate', publicKey: signingPublicKey(signingKey), signature: signRelayChallenge(signingKey, macId, control.nonce) });
        break;
      }
      case 'relay.authenticated':
        this.connected = true;
        this.send({ type: 'mobile.authorizations', devices: this.disk.current.pairedMobiles.map(({ mobileId, authHash }) => ({ mobileId, authHash })) });
        break;
      case 'pair.otpRegistered':
        if (this.waitingOtp?.requestId === control.requestId) this.waitingOtp.finish(control.expiresAt);
        break;
      case 'pair.request':
        void this.serial.run(() => this.acceptPair(control)).catch(() => this.send({ type: 'pair.reject', claimId: control.claimId }));
        break;
      case 'mobile.presence':
        if (!this.disk.current.pairedMobiles.some(({ mobileId }) => mobileId === control.mobileId)) break;
        this.seen.set(control.mobileId, { online: control.online, lastSeenAt: new Date().toISOString() });
        if (!control.online) this.forgetPeer(control.mobileId);
        break;
    }
  }
  private async acceptPair(control: Extract<RelayControl, { type: 'pair.request' }>) {
    const invite = this.invitation;
    const { claimId, mobileId, deviceName, mobilePubKey, proof } = control;
    if (!invite || invite.expires < Date.now() || !equalSecret(invite.hash, control.otpHash) ||
      !equalSecret(pairProof(invite.secret, this.mac.macId, control), proof) ||
      this.disk.current.pairedMobiles.some((device) => device.mobileId === mobileId)) {
      this.send({ type: 'pair.reject', claimId });
      return;
    }
    this.invitation = undefined;
    const accessToken = randomSecret();
    const authHash = relayAccessHash(accessToken);
    const key = deriveSessionKey(this.disk.current.exchangeKey, mobilePubKey, this.mac.macId, mobileId);
    const snapshot = await this.refresh();
    const encryptedWelcome = encrypt(key, this.mac.macId, mobileId, { accessToken, snapshot });
    this.disk.add({ mobileId, deviceName, mobilePubKey, authHash, pairedAt: new Date().toISOString() });
    this.send({ type: 'pair.accept', claimId, mobileId, authHash, encryptedWelcome });
  }
  private handleEnvelope(envelope: EncryptedEnvelope) {
    const mobileId = envelope.senderId;
    if (!this.connected || envelope.targetId !== this.mac.macId) return;
    const device = this.disk.current.pairedMobiles.find((entry) => entry.mobileId === mobileId);
    if (!device) return;
    const existing = this.peers.get(mobileId);
    const key = existing?.key ?? deriveSessionKey(this.disk.current.exchangeKey, device.mobilePubKey, this.mac.macId, mobileId);
    const data = decrypt(key, envelope, mobileId, this.mac.macId);
    const hello = channelHelloSchema.safeParse(data);
    if (hello.success) {
      const channel = randomId();
      this.subscriptions.delete(mobileId);
      this.peers.set(mobileId, { key, channel, inbound: 0, outbound: 0 });
      this.send(encrypt(key, this.mac.macId, mobileId, { kind: 'ready', nonce: hello.data.nonce, channel }));
      this.updateTimers();
      return;
    }
    const call = rpcCallSchema.safeParse(data);
    if (!call.success || !existing || call.data.channel !== existing.channel || call.data.seq !== existing.inbound + 1) return;
    const { method, params, id } = call.data;
    existing.inbound = call.data.seq;
    const action = parseAction(method, params);
    if (!action) {
      this.reply(mobileId, existing, id, { error: { code: 'BAD_REQUEST', message: '操作参数不正确' } });
      return;
    }
    if (isBotAction(action)) {
      // Calls that can wait on vendors run independently of the bridge's
      // pairing and write queue. Actual mutations still use host.execute.
      if (action.method === 'bot.chat' && action.params.kind !== 'list' && !existing.chat) {
        this.reply(mobileId, existing, id, { error: { code: 'CONFLICT', message: '请重新打开管家历史后再试' } });
        return;
      }
      void this.requestBot(action, id, mobileId).then(result => {
        if (this.peers.get(mobileId) !== existing) return;
        if (action.method === 'bot.getState') {
          // Capture the current state and subscribe in the same turn.
          this.reply(mobileId, existing, id, { result: { botState: this.bot!.state() } });
          existing.bot = true;
        } else {
          this.reply(mobileId, existing, id, { result });
          if (action.method === 'bot.chat' && action.params.kind === 'list') existing.chat = true;
        }
      }).catch(error => {
        this.reply(mobileId, existing, id, { error: error instanceof HostError ? { code: error.code, message: error.message } : fallback });
      });
      return;
    }
    // Keep the caller's session identity through any queued host writes.
    void this.serial.run(async () => {
      if (this.peers.get(mobileId) !== existing) return;
      try {
        let result: RpcResult = {};
        switch (action.method) {
          case 'state.getNow': result = { snapshot: await this.refresh() }; break;
          case 'trace.subscribe': existing.lastTrace = undefined; this.subscriptions.add(mobileId); this.updateTimers(); break;
          case 'trace.unsubscribe': existing.lastTrace = undefined; this.subscriptions.delete(mobileId); this.updateTimers(); break;
          case 'device.unbindSelf':
            if (action.params.mobileId !== mobileId) throw new HostError('FORBIDDEN', '只能解绑当前手机');
            this.disk.remove(mobileId);
            this.reply(mobileId, existing, id, { result });
            this.revoke(mobileId);
            return;
          default:
            result = await this.host.execute(action);
            if (action.method !== 'account.test') result = { ...result, snapshot: await this.refresh() };
        }
        this.reply(mobileId, existing, id, { result });
      } catch (error) {
        const detail = error instanceof HostError ? { code: error.code, message: error.message } : fallback;
        this.reply(mobileId, existing, id, { error: detail });
      }
    }).catch(() => { this.issue = '本机操作未完成'; });
  }
  private reply(mobileId: string, peer: Peer, id: string, body: object) {
    if (this.peers.get(mobileId) === peer) this.transmit(mobileId, peer, { kind: 'result', id, ...body });
  }
  private event(mobileId: string, event: Event) {
    const peer = this.peers.get(mobileId);
    if (peer) this.transmit(mobileId, peer, { kind: 'event', ...event });
  }
  private transmit(mobileId: string, peer: Peer, body: object) {
    const seq = peer.outbound + 1;
    this.send(encrypt(peer.key, this.mac.macId, mobileId, { ...body, channel: peer.channel, seq }));
    peer.outbound = seq;
  }
  private forgetPeer(mobileId: string) {
    this.peers.delete(mobileId);
    this.subscriptions.delete(mobileId);
    this.updateTimers();
  }
  private revoke(mobileId: string) {
    this.bot?.chat.stop(mobileId);
    this.send({ type: 'mobile.revoke', mobileId });
    this.forgetPeer(mobileId);
    this.seen.delete(mobileId);
  }
  private refresh(): Promise<MagpieStateSnapshot> {
    return this.samples.run(async () => {
      try {
        this.issue = '';
        const observed = snapshotSchema.parse(await this.host.collect(this.mac, (this.state?.revision ?? 0) + 1));
        this.bot?.observe(observed);
        const revision = (this.state?.revision ?? 0) + 1;
        const next = { ...observed, revision, botSummary: this.bot?.store.cursor().summary };
        const update = snapshotUpdate(this.state, next);
        if (!update) return this.state!;
        this.state = next;
        for (const mobileId of this.peers.keys()) this.event(mobileId, { method: 'state.sync', params: update });
        return next;
      } catch (error) {
        this.issue = '无法读取本机 Magpie 状态';
        throw error;
      }
    });
  }
  private async pollState() {
    if (this.sampling) return;
    this.sampling = true;
    try { await this.refresh(); }
    catch { /* The next explicit request reports the failure to the phone. */ }
    finally { this.sampling = false; }
  }
  private async pollTrace() {
    if (this.traceLoading) return;
    this.traceLoading = true;
    try {
      const batch = traceBatchSchema.parse(await this.host.traces());
      const sample: TraceSample = { inFlightCount: batch.inFlightCount, rows: new Map(batch.items.map(item => [item.routeId, JSON.stringify(item)])) };
      for (const mobileId of this.subscriptions) {
        const peer = this.peers.get(mobileId);
        if (!peer) continue;
        const previous = peer.lastTrace;
        const items = previous ? batch.items.filter(item => previous.rows.get(item.routeId) !== sample.rows.get(item.routeId)) : batch.items;
        // v1 phones merge rows by route ID. Each new subscription needs its own complete first batch.
        if (!previous || items.length || previous.inFlightCount !== sample.inFlightCount) {
          const params: TraceBatch = { inFlightCount: sample.inFlightCount, items };
          this.event(mobileId, { method: 'trace.batch', params });
        }
        peer.lastTrace = sample;
      }
    } catch { this.issue = '无法读取实时请求'; }
    finally { this.traceLoading = false; }
  }
  private updateTimers() {
    if (this.peers.size && !this.snapshotTimer) this.snapshotTimer = setInterval(() => void this.pollState(), 500);
    if (!this.peers.size && this.snapshotTimer) { clearInterval(this.snapshotTimer); this.snapshotTimer = undefined; }
    if (this.subscriptions.size && !this.traceTimer) {
      this.traceTimer = setInterval(() => void this.pollTrace(), 500);
      void this.pollTrace();
    }
    if (!this.subscriptions.size && this.traceTimer) { clearInterval(this.traceTimer); this.traceTimer = undefined; }
  }
}
