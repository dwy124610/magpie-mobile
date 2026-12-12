import {
  MAX_ENVELOPE_BYTES, botResultMatches, channelReadySchema, decrypt, encrypt, envelopeSchema, isBotMethod, pairAcceptedSchema,
  pairClaimSchema, pairProof, pairWelcomeSchema, parseAction, parsePairUri, randomId, randomSecret, relayClaimToken,
  relayControlSchema, relayHttp, relayKeyFailure, rpcEventSchema, rpcReplySchema, webRandom,
} from '@magpie-mobile/protocol';
import type {
  ActionMethod, ActionParams, BotChatEvent, BotState, MagpieStateSnapshot, RandomBytes, RelayControl, RpcErrorCode, RpcEvent, RpcReply, RpcResult, TraceBatch, TransportKind, SubscriptionAccess, Subscriptions,
} from '@magpie-mobile/protocol';
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import { deriveSessionKey, xPublicKey } from './keyAgreement';
import { mergeTraces, shareUnchanged } from './reconcile';
import { mergeBotCursor, mergeBotState, reduceBotEvent } from './bot/session';
import { CompanionVault, VAULT_ERROR, metadata } from './companionVault';
import type { MacRecord, Selection, Vault } from './companionVault';
import { describeRelay, relayOffline, transportFailures } from './transportPresentation';
import type { TransportFailure } from './transportPresentation';

export type { Vault } from './companionVault';
export type { RandomBytes } from '@magpie-mobile/protocol';

export class CompanionRpcError extends Error {
  constructor(readonly code: RpcErrorCode, message: string) { super(message); }
}

export type CompanionState = Selection & {
  loaded: boolean;
  status: 'connecting' | 'online' | 'offline' | 'idle';
  snapshot: MagpieStateSnapshot | null;
  subscriptionAccess?: SubscriptionAccess;
  subscriptions?: Subscriptions;
  subscriptionError?: string;
  bot: BotState | null;
  botChatEvent?: BotChatEvent;
  traces: TraceBatch;
  error: string | null;
  transportFailure: TransportFailure | null;
};

type Timer = ReturnType<typeof setTimeout>;
type Pending = { timer: Timer; method: ActionMethod; resolve(result: RpcResult): void; reject(error: Error): void };
type Channel = { id: string; inbound: number; outbound: number; snapshot: MagpieStateSnapshot | null };
type Diagnostic = {
  at: number; event: 'handshake' | 'sync' | 'close' | 'timeout' | 'recovered' | 'network' | 'legacy';
  phase: Session['phase']; elapsedMs: number; code?: number;
};
type Session = {
  started: number;
  probeTimer?: Timer;
  legacy?: boolean;
  closeCode?: number;
  macId: string;
  transport: TransportKind;
  phase: 'opening' | 'presence' | 'hello' | 'sync' | 'online';
  socket?: WebSocket;
  closeFailure?: TransportFailure;
  peer?: { mobileId: string; key: Uint8Array };
  nonce?: string;
  channel?: Channel;
  timer?: Timer;
  live: boolean;
  liveRequest?: Promise<RpcResult>;
  botSynced?: boolean;
  pending: Map<string, Pending>;
};

const emptyTraces = (): TraceBatch => ({ inFlightCount: 0, items: [] });
// Generating a validator on first use stalls Hermes on full snapshots.
const snapshotParse = { jitless: true };
const connectTimeout = 12_000;
// Allow the host deadline plus one snapshot read. Keep short connection
// operations bounded separately by connectTimeout.
const rpcTimeout = (method: ActionMethod) => method === 'connection.probe' ? 5_000 : method === 'account.checkin' ? 130_000
  : method === 'quota.spendReset' || method === 'quota.refresh' || method === 'bot.confirmAction' || method === 'provider.models.set' ? 60_000 : 35_000;
const offline = relayOffline();
const sessionEnded = 'Mac 会话已断开，请重试。';
const actionFailed = 'Mac 未完成操作，请重试。';
const traceFailed = '无法更新实时请求，请重试。';
const closed = '连接已关闭。';

function frameSnapshot(frame: RpcReply | RpcEvent): MagpieStateSnapshot | undefined {
  if (frame.kind === 'result') return 'result' in frame ? frame.result.snapshot : undefined;
  if (frame.method === 'state.sync' && 'full' in frame.params) return frame.params.full;
}

export class Companion {
  readonly store: StoreApi<CompanionState> = createStore<CompanionState>(() => ({
    loaded: false, macs: [], activeMacId: null, status: 'idle', snapshot: null, bot: null, traces: emptyTraces(), error: null, transportFailure: null,
  }));

  private readonly records: CompanionVault;
  private writes = Promise.resolve();
  private session?: Session;
  private pairing?: AbortController;
  private foreground = true;
  private recoveryStarted?: number;
  private readonly log: Diagnostic[] = [];
  diagnostics() { return this.log.map(entry => ({ ...entry })); }
  private record(session: Session, event: Diagnostic['event'], start = session.started) {
    const at = Date.now();
    this.log.push({ at, event, phase: session.phase, elapsedMs: Math.max(0, at - start), code: session.closeCode });
    if (this.log.length > 100) this.log.shift();
  }

  networkChanged(connected: boolean) {
    const id = this.store.getState().activeMacId;
    if (!id || !this.foreground || this.disposed || this.blocked.has(id)) return;
    if (this.session) this.record(this.session, 'network');
    if (!connected) {
      if (this.session) this.disconnect(this.session, '网络不可用，正在重连。');
    } else this.reconnect();
  }

  private scheduleProbe(session: Session) {
    if (this.session !== session || session.phase !== 'online') return;
    session.probeTimer = setTimeout(async () => {
      if (this.session !== session) return;
      try {
        if (session.legacy) {
          // Old bridges lack a fast path. Check only idle connections.
          if (!session.pending.size) await this.request(session, 'state.getNow', {});
        } else if (!(await this.request(session, 'connection.probe', {})).ok) {
          session.legacy = true;
          this.record(session, 'legacy');
        }
      } catch (error) {
        if (this.session !== session) return;
        if (error instanceof CompanionRpcError) {
          session.legacy = true;
          this.record(session, 'legacy');
        } else return this.disconnect(session, '连接探测超时，正在重连。');
      }
      this.scheduleProbe(session);
    }, session.legacy ? 60_000 : 10_000);
  }
  private retry?: Timer;
  private retryDelay = 250;
  private missingRoomAttempts = 0;
  private live = false;
  private botMac?: string;
  private disposed = false;
  private subscriptionRead = 0;
  private readonly blocked = new Map<string, TransportFailure>();
  private readonly bindingRemovedListeners = new Set<(macId: string) => void>();
  private readonly chatEventListeners = new Set<(event: BotChatEvent) => void>();

  constructor(vault: Vault, private readonly random: RandomBytes = webRandom, private readonly openFrame: typeof decrypt = decrypt) {
    this.records = new CompanionVault(vault);
  }

  onBindingRemoved(listener: (macId: string) => void) {
    this.bindingRemovedListeners.add(listener);
    return () => { this.bindingRemovedListeners.delete(listener); };
  }

  onBotChatEvent(listener: (event: BotChatEvent) => void): () => void {
    this.chatEventListeners.add(listener);
    return () => { this.chatEventListeners.delete(listener); };
  }

  load(): Promise<void> {
    return this.serial(async () => {
      if (!this.disposed) await this.ensureLoaded();
    });
  }

  bind(uri: string, deviceName: string): Promise<void> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const record = await this.claim(uri, deviceName);
      if (this.disposed) throw new Error(closed);
      const { macs, activeMacId } = this.store.getState();
      const previous = macs.find((mac) => mac.macId === record.macId);
      record.alias = previous?.alias;
      const item = metadata(record);
      const next: Selection = {
        macs: previous ? macs.map((mac) => mac.macId === record.macId ? item : mac) : [...macs, item],
        activeMacId: record.macId,
      };
      await this.records.bind(record, activeMacId === record.macId ? undefined : next);
      this.blocked.delete(record.macId);
      this.activate(next, null, record);
    });
  }

  select(macId: string): Promise<void> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const { macs, activeMacId } = this.store.getState();
      if (!macs.some((mac) => mac.macId === macId)) throw new Error('未找到已绑定的 Mac。');
      if (macId === activeMacId) return;
      const selection = { macs, activeMacId: macId };
      await this.records.saveSelection(selection);
      this.activate(selection);
    });
  }

  rename(macId: string, alias: string): Promise<void> {
    return this.serial(async () => {
      await this.ensureLoaded();
      const name = alias.trim();
      if (name.length > 80) throw new Error('Mac 备注不能超过 80 个字符。');
      const { macs } = this.store.getState();
      const item = macs.find((mac) => mac.macId === macId);
      if (!item) throw new Error('未找到已绑定的 Mac。');
      const nextAlias = name || undefined;
      if (item.alias === nextAlias) return;
      const record = await this.records.get(macId);
      if (!record) throw new Error(VAULT_ERROR);
      record.alias = nextAlias;
      await this.records.write(record);
      if (!this.disposed) this.store.setState({ macs: macs.map((mac) => mac.macId === macId ? metadata(record) : mac) });
    });
  }

  reconnect(): void {
    const { activeMacId, macs } = this.store.getState();
    if (activeMacId && this.foreground && this.blocked.get(activeMacId) !== 'rebind') this.activate({ macs, activeMacId }, null, undefined, true);
  }

  setForeground(active: boolean): void {
    if (this.disposed || active === this.foreground) return;
    this.foreground = active;
    this.retryDelay = 250;
    if (active) {
      const { activeMacId, macs } = this.store.getState();
      if (activeMacId) {
        this.recoveryStarted = Date.now();
        this.activate({ activeMacId, macs });
      }
    }
    else {
      clearTimeout(this.retry);
      if (this.session) {
        this.closeSession();
        this.store.setState({ status: 'offline', error: null });
      }
    }
  }

  run = async <M extends ActionMethod>(method: M, params: ActionParams<M>, requestId?: string): Promise<RpcResult> => {
    const session = this.session;
    if (session?.phase !== 'online') throw new Error(sessionEnded);
    if (method === 'bot.getState') this.botMac = session.macId;
    return this.request(session, method, params, requestId);
  };

  reloadSubscriptions = async () => {
    const session = this.session;
    if (!session || session.phase !== 'online' || !this.store.getState().subscriptionAccess?.shared) return;
    const read = ++this.subscriptionRead;
    this.store.setState({ subscriptionError: undefined });
    const current = () => this.session === session && this.subscriptionRead === read && this.store.getState().subscriptionAccess?.shared;
    try {
      const result = await this.request(session, 'subscriptions.read', {});
      if (current()) this.store.setState({ subscriptions: result.subscriptions, subscriptionError: result.subscriptions ? undefined : '订阅额度暂不可用' });
    } catch (error) {
      if (!current()) return;
      if (error instanceof CompanionRpcError && error.code === 'FORBIDDEN') {
        this.applySubscriptionAccess({ shared: false, notificationsAllowed: false, notificationsEnabled: false });
      } else {
        this.store.setState({ subscriptionError: '无法读取订阅额度，请重试' });
      }
    }
  };

  private applySubscriptionAccess(access: SubscriptionAccess) {
    const previous = this.store.getState().subscriptionAccess;
    if (!access.shared) {
      this.subscriptionRead++;
      this.store.setState({ subscriptionAccess: access, subscriptions: undefined, subscriptionError: undefined });
    } else {
      this.store.setState({ subscriptionAccess: access });
      if (!previous?.shared) void this.reloadSubscriptions();
    }
  }

  async runArena(macId: string, params: ActionParams<'arena.request'>) {
    const session = this.session;
    if (session?.phase !== 'online' || session.macId !== macId) throw new Error(sessionEnded);
    return (await this.request(session, 'arena.request', params)).arena;
  }

  unbind(): Promise<void> {
    const session = this.session;
    return this.serial(async () => {
      const mobileId = session?.peer?.mobileId;
      if (!session || !mobileId || session !== this.session || session.phase !== 'online') throw new Error(sessionEnded);
      const result = await this.request(session, 'device.unbindSelf', { mobileId });
      if (result.ok === false || result.errorText) throw new Error(actionFailed);
      this.disconnect(session, null);
      await this.removeBinding(session.macId, mobileId);
    });
  }

  forget(macId: string): Promise<void> {
    return this.serial(async () => {
      await this.ensureLoaded();
      await this.removeBinding(macId);
    });
  }

  setLive(active: boolean): void {
    if (this.disposed) return;
    this.live = active;
    if (this.session) this.syncLive(this.session);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.retry);
    this.pairing?.abort();
    this.closeSession();
    this.clearSubscriptions();
    this.store.setState({ status: 'idle', snapshot: null, bot: null, traces: emptyTraces(), error: null });
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.then(() => undefined, () => undefined);
    return result;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.disposed) throw new Error(closed);
    if (this.store.getState().loaded) return;
    try {
      const { selection, activeRecord } = await this.records.load();
      this.activate(selection, null, activeRecord);
    } catch {
      if (!this.disposed) this.store.setState({ error: VAULT_ERROR });
      throw new Error(VAULT_ERROR);
    }
    if (this.disposed) throw new Error(closed);
  }

  private async claim(uri: string, deviceName: string): Promise<MacRecord> {
    let link: ReturnType<typeof parsePairUri>;
    try { link = parsePairUri(uri); }
    catch { throw new Error('配对链接无效，请扫描 Mac 上的二维码。'); }

    const abort = new AbortController();
    this.pairing = abort;
    const timer = setTimeout(() => abort.abort(), connectTimeout);
    let key: Uint8Array | undefined;
    let errorMessage = '绑定失败，请确认 Mac 在线并刷新配对码后重试。';
    try {
      const { macId, relay, otp, pub } = link;
      const privateKey = randomSecret(this.random);
      const device = {
        mobileId: randomId(this.random), mobilePubKey: await xPublicKey(privateKey),
        deviceName: deviceName.trim().slice(0, 80).trim() || '手机',
      };
      key = await deriveSessionKey(privateKey, pub, macId, device.mobileId);
      // Only the derived claim token and device-bound proof go over HTTP, never the QR secret.
      const claim = pairClaimSchema.parse({ macId, otp: relayClaimToken(otp), ...device, proof: pairProof(otp, macId, device) });
      const response = await fetch(`${relayHttp(relay)}/pair/claim`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(claim),
        redirect: 'error', signal: abort.signal,
      }).catch(error => {
        errorMessage = relayOffline(describeRelay(relay).kind);
        throw error;
      });
      if (!response.ok) throw new Error();
      const { encryptedWelcome } = pairAcceptedSchema.parse(await response.json());
      const { accessToken, snapshot } = pairWelcomeSchema.parse(await this.openFrame(key, encryptedWelcome, macId, device.mobileId), snapshotParse);
      if (snapshot.macInfo.macId !== macId) throw new Error();
      return {
        macId, relay, mobileId: device.mobileId, privateKey, macPublicKey: pub, accessToken,
        hostname: snapshot.macInfo.hostname || link.name, magpieVersion: snapshot.macInfo.magpieVersion || undefined,
      };
    } catch {
      throw new Error(errorMessage);
    } finally {
      key?.fill(0);
      clearTimeout(timer);
      this.pairing = undefined;
    }
  }

  private activate(selection: Selection, error: string | null = null, record?: MacRecord, retryBlocked = false): void {
    if (this.disposed) return;
    clearTimeout(this.retry);
    this.closeSession();
    const { activeMacId } = selection;
    const previous = this.store.getState();
    const sameMac = previous.activeMacId === activeMacId;
    if (!sameMac || record) {
      this.clearSubscriptions();
      this.log.length = 0;
      this.missingRoomAttempts = 0;
      this.recoveryStarted = undefined;
      this.botMac = undefined; this.retryDelay = 250;
    }
    const active = selection.macs.find(mac => mac.macId === activeMacId);
    const failure = activeMacId ? this.blocked.get(activeMacId) : undefined;
    const session: Session | undefined = active && this.foreground && (!failure || retryBlocked) ? {
      started: Date.now(), macId: active.macId, transport: describeRelay(active.relay).kind, phase: 'opening', pending: new Map(), live: false,
    } : undefined;
    this.session = session;
    this.store.setState({
      ...selection, loaded: true, status: session ? 'connecting' : activeMacId ? 'offline' : 'idle',
      snapshot: sameMac && !record ? previous.snapshot : null, traces: sameMac && !record ? previous.traces : emptyTraces(),
      error: failure && !session ? transportFailures[failure] : error, transportFailure: failure ?? null,
      bot: sameMac && !record ? previous.bot : null, botChatEvent: undefined,
    });
    if (session && this.session === session) {
      session.timer = setTimeout(() => {
        this.record(session, 'timeout');
        this.disconnect(session, session.phase === 'sync' ? 'Mac 首次同步超时，正在重连。'
          : session.phase === 'hello' ? 'Mac 握手超时，正在重连。' : relayOffline(session.transport));
      }, connectTimeout);
      void this.open(session, record);
    }
  }

  private async open(session: Session, knownRecord?: MacRecord): Promise<void> {
    try {
      const record = knownRecord ?? await this.records.get(session.macId);
      if (this.session !== session) return;
      if (!record) throw new Error(VAULT_ERROR);
      const { macId, mobileId, relay, privateKey, macPublicKey, accessToken } = record;
      const key = await deriveSessionKey(privateKey, macPublicKey, macId, mobileId);
      if (this.session !== session) { key.fill(0); return; }
      session.peer = { mobileId, key };
      this.attachSocket(session, `${relay}/ws/mobile/${macId}`, accessToken, mobileId);
    } catch {
      this.disconnect(session, offline);
    }
  }

  private attachSocket(session: Session, url: string, accessToken: string, mobileId: string): void {
    const socket = new WebSocket(url);
    session.socket = socket;
    socket.onopen = () => {
      if (this.session !== session || session.phase !== 'opening') return;
      socket.onopen = null;
      session.phase = 'presence';
      try { this.send(session, { type: 'mobile.authenticate', mobileId, accessToken }); }
      catch { this.disconnect(session, offline); }
    };
    let incoming = Promise.resolve();
    let queued = 0;
    socket.onmessage = ({ data }) => {
      if (this.session !== session || typeof data !== 'string' || data.length > MAX_ENVELOPE_BYTES) return;
      queued += data.length;
      if (queued > 4 * MAX_ENVELOPE_BYTES) return this.disconnect(session, offline);
      // Native decryption is asynchronous. Apply controls and encrypted sequence numbers in wire order.
      incoming = incoming.then(async () => {
        if (this.session === session) await this.receive(session, data);
      }).catch(() => this.disconnect(session, offline)).finally(() => { queued -= data.length; });
    };
    socket.onclose = ({ code }) => {
      // Drain authenticated events first, including a notice to rebind or remove this Mac.
      session.closeCode = code;
      session.closeFailure = relayKeyFailure(code);
      incoming = incoming.then(() => {
        if (this.session !== session) return;
        // Older relays also send 1008 before the Mac has recreated its room.
        // Two read-only retries cover the Mac's 750 ms reconnect delay.
        // A device.revoked frame always clears immediately in control().
        const waitingForMac = code === 1008 && session.phase === 'presence' &&
          !!this.store.getState().snapshot && this.missingRoomAttempts++ < 2;
        const message = waitingForMac ? '正在等待 Mac 重新连接中继。'
          : code === 1008 ? 'Mac 离线或授权已失效，请检查配对。' : relayOffline(session.transport);
        this.disconnect(session, message, undefined, code === 1008 && !waitingForMac);
      });
    };
  }

  private send(session: Session, packet: object): void {
    if (session.socket?.readyState !== WebSocket.OPEN) throw new Error(sessionEnded);
    session.socket.send(JSON.stringify(packet));
  }

  private async receive(session: Session, raw: string): Promise<void> {
    let message: unknown;
    try { message = JSON.parse(raw); } catch { return; }
    const control = relayControlSchema.safeParse(message);
    if (control.success) return this.control(session, control.data);
    const peer = session.peer;
    if (!peer || (session.phase !== 'hello' && !session.channel)) return;
    const envelope = envelopeSchema.safeParse(message);
    if (!envelope.success) return;
    let data: unknown;
    try { data = await this.openFrame(peer.key, envelope.data, session.macId, peer.mobileId); } catch { return; }
    if (session !== this.session) return;

    const channel = session.channel;
    if (!channel) {
      const ready = channelReadySchema.safeParse(data);
      if (!ready.success || ready.data.nonce !== session.nonce) return;
      session.channel = { id: ready.data.channel, inbound: 0, outbound: 0, snapshot: null };
      this.record(session, 'handshake');
      session.phase = 'sync';
      void this.finishConnection(session);
      return;
    }
    if (!data || typeof data !== 'object' || !('kind' in data)) return;
    const parsed = data.kind === 'event' ? rpcEventSchema.safeParse(data, snapshotParse) : rpcReplySchema.safeParse(data, snapshotParse);
    if (!parsed.success) return;
    const frame = parsed.data;
    if (frame.channel !== channel.id || frame.seq !== channel.inbound + 1) return;
    const snapshot = frameSnapshot(frame);
    if (snapshot && snapshot.macInfo.macId !== session.macId) return;
    channel.inbound = frame.seq;
    if (frame.kind === 'result') this.receiveReply(session, frame);
    else this.receiveEvent(session, channel, frame);
  }

  private control(session: Session, control: RelayControl): void {
    if (control.type === 'device.revoked') {
      // Relay controls can disconnect but can never remove a locally stored binding.
      this.disconnect(session, '设备授权已失效，请检查配对。', undefined, true);
      return;
    }
    if (control.type !== 'mac.presence' || session.phase === 'opening') return;
    if (!control.online) return this.disconnect(session, 'Mac 已离线，正在等待重新连接。');
    if (session.phase !== 'presence' || !session.peer) return;
    try {
      const nonce = randomId(this.random);
      session.nonce = nonce;
      session.phase = 'hello';
      this.send(session, encrypt(session.peer.key, session.peer.mobileId, session.macId, { kind: 'hello', nonce }, this.random));
    } catch { this.disconnect(session, offline); }
  }

  private async finishConnection(session: Session): Promise<void> {
    try {
      const result = await this.request(session, 'state.getNow', {});
      if (this.session !== session) return;
      const snapshot = session.channel?.snapshot;
      if (!result.snapshot || !snapshot || result.ok === false || result.errorText) throw new Error(offline);
      clearTimeout(session.timer);
      this.retryDelay = 250;
      this.missingRoomAttempts = 0;
      this.blocked.delete(session.macId);
      this.record(session, 'sync');
      if (this.recoveryStarted !== undefined) this.record(session, 'recovered', this.recoveryStarted);
      this.recoveryStarted = undefined;
      session.phase = 'online';
      this.scheduleProbe(session);
      this.store.setState({ status: 'online', snapshot, error: null, transportFailure: null });
      if (this.session === session) {
        this.syncLive(session);
        if (snapshot.subscriptionsSupported) {
          const refresh = this.store.getState().subscriptionAccess?.shared;
          void this.request(session, 'subscriptions.status', {}).then(result => {
            if (this.session === session && refresh && result.subscriptionAccess?.shared) void this.reloadSubscriptions();
          }).catch(() => { if (this.session === session) this.clearSubscriptions(); });
        } else this.clearSubscriptions();
      }
      if (this.session === session && this.botMac === session.macId) {
        void this.request(session, 'bot.getState', {}).catch(() => { /* Opening the panel reports errors locally. */ });
      }
    } catch { this.disconnect(session, offline); }
  }

  private async request<M extends ActionMethod>(session: Session, method: M, params: ActionParams<M>, requestId?: string): Promise<RpcResult> {
    const { channel, peer } = session;
    if (this.session !== session || !channel || !peer) throw new Error(sessionEnded);
    const action = parseAction(method, params);
    if (!action) throw new Error('操作参数无效。');
    const seq = channel.outbound + 1;
    let id: string;
    let packet: ReturnType<typeof encrypt>;
    try {
      id = requestId ?? randomId(this.random);
      if (session.pending.has(id)) throw new Error();
      packet = encrypt(peer.key, peer.mobileId, session.macId, { kind: 'call', id, channel: channel.id, seq, ...action }, this.random);
    } catch { throw new Error(actionFailed); }
    return new Promise<RpcResult>((resolve, reject) => {
      const started = Date.now();
      const timer = setTimeout(() => {
        this.record(session, 'timeout', started);
        session.pending.delete(id);
        reject(new Error('等待 Mac 响应超时，请先检查操作是否已生效。'));
      }, rpcTimeout(method));
      session.pending.set(id, { timer, method, resolve, reject });
      channel.outbound = seq;
      try { this.send(session, packet); }
      catch { this.disconnect(session, offline); }
    });
  }

  private receiveReply(session: Session, frame: RpcReply): void {
    const pending = session.pending.get(frame.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    session.pending.delete(frame.id);
    const bot = isBotMethod(pending.method) ? pending.method : undefined;
    if ('error' in frame) return pending.reject(new CompanionRpcError(frame.error.code, (bot || pending.method.startsWith('modelTrace.') ||
      pending.method.startsWith('provider.models.')) ? frame.error.message || actionFailed : actionFailed));
    const { result } = frame;
    if (bot && !botResultMatches(bot, result)) return pending.reject(new Error('本机插件没有返回管家状态，请在 Mac 检查版本。'));
    if (bot && result.botState) {
      const authoritative = bot === 'bot.getState' && !session.botSynced;
      if (bot === 'bot.getState') session.botSynced = true;
      this.store.setState(({ bot }) => ({ bot: mergeBotState(authoritative ? null : bot, result.botState!) }));
    }
    if (bot && result.botCursor) this.store.setState(({ bot }) => ({ bot: mergeBotCursor(bot, result.botCursor!) }));
    pending.resolve(result.errorText ? { ...result, errorText: actionFailed } : result);
    if (result.snapshot) this.applySnapshot(session, result.snapshot);
    if (result.subscriptionAccess) this.applySubscriptionAccess(result.subscriptionAccess);
  }

  private receiveEvent(session: Session, channel: Channel, event: RpcEvent): void {
    switch (event.method) {
      case 'state.sync': {
        const update = event.params;
        if ('full' in update) this.applySnapshot(session, update.full);
        else if (channel.snapshot && update.revision > channel.snapshot.revision) {
          this.applySnapshot(session, { ...channel.snapshot, ...update.patch, revision: update.revision });
        }
        break;
      }
      case 'subscriptions.access':
        this.applySubscriptionAccess(event.params);
        break;
      case 'trace.batch':
        if (this.live && session.phase === 'online') {
          const previous = this.store.getState().traces;
          const traces = mergeTraces(previous, event.params, channel.snapshot?.quotas);
          if (traces !== previous) this.store.setState({ traces });
        }
        break;
      case 'bot.event':
        if (this.botMac === session.macId) this.store.setState(({ bot }) => ({ bot: reduceBotEvent(bot, event.params) }));
        break;
      case 'bot.chat.event':
        this.store.setState({ botChatEvent: event.params });
        for (const listener of this.chatEventListeners) {
          try { listener(event.params); } catch { /* Isolate subscriber errors from wire processing. */ }
        }
        break;
      case 'transport.rebindRequired':
        this.disconnect(session, null, 'rebind');
        break;
      case 'device.unbound': {
        const mobileId = session.peer?.mobileId;
        this.disconnect(session, null);
        // The authenticated event is authoritative even when the relay closes immediately after it.
        if (mobileId) void this.serial(() => this.removeBinding(session.macId, mobileId)).catch(() => { /* Store reports vault failures. */ });
        break;
      }
    }
  }

  private applySnapshot(session: Session, snapshot: MagpieStateSnapshot): void {
    const channel = session.channel;
    if (!channel || (channel.snapshot && snapshot.revision <= channel.snapshot.revision)) return;
    channel.snapshot = shareUnchanged(channel.snapshot ?? this.store.getState().snapshot, snapshot);
    if (session.phase === 'online') this.store.setState({ snapshot: channel.snapshot });
  }

  private syncLive(session: Session): void {
    const live = this.live;
    if (session.phase !== 'online' || session.live === live) return;
    session.live = live;
    const request = this.request(session, live ? 'trace.subscribe' : 'trace.unsubscribe', {});
    session.liveRequest = request;
    const settle = (failed: boolean) => {
      if (this.session !== session || session.liveRequest !== request) return;
      session.liveRequest = undefined;
      if (failed) {
        session.live = !live;
        this.store.setState({ error: traceFailed });
      } else if (this.store.getState().error === traceFailed) this.store.setState({ error: null });
    };
    void request.then((result) => settle(result.ok === false || Boolean(result.errorText)), () => settle(true));
  }

  private async removeBinding(macId: string, mobileId?: string): Promise<void> {
    const { macs, activeMacId } = this.store.getState();
    if (!macs.some((mac) => mac.macId === macId)) return;
    try {
      const record = await this.records.get(macId);
      // A queued notification must not remove credentials from a subsequent QR bind.
      if (mobileId && record && record.mobileId !== mobileId) return;
      if (this.session?.macId === macId) this.disconnect(this.session, null);
      if (record) await this.records.remove(macId);
      for (const listener of this.bindingRemovedListeners) listener(macId);
      this.blocked.delete(macId);
      const remaining = macs.filter((mac) => mac.macId !== macId);
      const selection = { macs: remaining, activeMacId: activeMacId === macId ? remaining[0]?.macId ?? null : activeMacId };
      let issue: string | null = null;
      try { await this.records.saveSelection(selection); } catch { issue = VAULT_ERROR; }
      if (!this.disposed) {
        if (activeMacId === macId) this.activate(selection, issue);
        else this.store.setState({ macs: remaining });
      }
      if (issue) throw new Error(issue);
    } catch {
      if (!this.disposed && this.store.getState().activeMacId === macId) this.store.setState({ error: VAULT_ERROR });
      throw new Error(VAULT_ERROR);
    }
  }

  private disconnect(session: Session, error: string | null, failure?: TransportFailure, revoked = false): void {
    if (this.session !== session) return;
    const reason = failure ?? session.closeFailure;
    if (reason) this.blocked.set(session.macId, reason);
    const blocked = this.blocked.get(session.macId);
    const clear = revoked || !!blocked || !error;
    if (clear) this.clearSubscriptions();
    this.recoveryStarted ??= Date.now();
    this.closeSession();
    this.store.setState({ status: 'offline',
      ...(clear ? { snapshot: null, traces: emptyTraces(), bot: null, botChatEvent: undefined } : {}),
      error: blocked ? transportFailures[blocked] : error, transportFailure: blocked ?? null });
    if (error && !blocked && this.foreground && !this.disposed && !this.session) {
      this.retry = setTimeout(() => this.reconnect(), this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 4_000);
    }
  }

  private clearSubscriptions() {
    this.store.setState({ subscriptionAccess: undefined, subscriptions: undefined, subscriptionError: undefined });
  }

  private closeSession(): void {
    const session = this.session;
    this.session = undefined;
    this.subscriptionRead++;
    if (!this.store.getState().subscriptionAccess?.shared) this.clearSubscriptions();
    if (!session) return;
    this.record(session, 'close');
    clearTimeout(session.timer);
    clearTimeout(session.probeTimer);
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(sessionEnded));
    }
    session.pending.clear();
    session.peer?.key.fill(0);
    session.peer = undefined;
    session.channel = undefined;
    const socket = session.socket;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try { if (socket.readyState < WebSocket.CLOSING) socket.close(); }
    catch { /* The session is already detached. */ }
  }
}
