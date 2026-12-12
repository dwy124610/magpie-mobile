import type { createModelTraceCaller, readModelTraceReports } from './modelTrace';
import { dirname, join } from 'node:path';
import {
  OTP_TTL, channelHelloSchema, createPairUri, decrypt, deriveSessionKey, encrypt, envelopeSchema, equalSecret,
  isBotAction, otpHash, pairProof, parseAction, randomId, randomSecret, relayAccessHash, relayClaimToken, relayControlSchema, relayKeyFailure,
  rpcCallSchema, pushTicketNonce, signingPublicKey, signRelayChallenge, snapshotSchema, traceBatchSchema, xPublicKey,
} from '@magpie-mobile/protocol';
import type { Action, BotAction, BotChatEvent, BotEvent, EncryptedEnvelope, Event, MagpieStateSnapshot, RelayControl, RpcErrorCode, RpcResult, TraceBatch, TransportQuota, SubscriptionAccess, Subscriptions } from '@magpie-mobile/protocol';
import { BotService } from './bot/service';
import { snapshotUpdate } from './stateUpdate';
import { Serial } from './atomic';
import { HostError } from './hostContract';
import type { MagpieHost } from './hostContract';
import type { IdentityStore } from './identity';
import type { SubscriptionPush } from './subscriptionPush';
import { lanHosts, lanUnavailable, officialKeyIssues as keyIssues, probeVps, startLanRelay, TransportSettings, verifyOfficialKey } from './transport';
import type { TransportDraft, TransportRoute } from './transport';
import type { createArenaCaller } from './arena';

type Pairing = { uri: string; expiresAt: string };
type TraceSample = { inFlightCount: number; rows: Map<string, string> };
type Peer = { channel: string; key: Uint8Array; inbound: number; outbound: number; subscriptionAware?: boolean; lastTrace?: TraceSample; bot?: boolean; chat?: boolean; arenaPending?: number; modelTracePending?: number };
const stopped = new HostError('UNAVAILABLE', 'Mac 未连接加密中继');
const fallback: { code: RpcErrorCode; message: string } = { code: 'HOST_ERROR', message: '本机 Magpie 未完成操作，请稍后再试' };
type SubscriptionAction = Extract<Action, { method: `subscriptions.${string}` }>;
const isSubscriptionAction = (action: Action): action is SubscriptionAction => action.method.startsWith('subscriptions.');
export const bindingTransport = (route: TransportRoute) => `${route.kind} ${route.pairRelay}`;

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
  private readonly desktopChatEpoch = randomId();
  private desktopChatHead = 0;
  private desktopAlertRevision = 0;
  private readonly desktopChatEvents: Array<{ seq: number; event: BotChatEvent }> = [];
  private state?: MagpieStateSnapshot;
  private invitation?: { secret: string; hash: string; expires: number };
  private waitingOtp?: { requestId: string; finish: (expiresAt?: string) => void };
  private sampling = false;
  private issue = '';
  private connectionIssue = '';
  private quota?: TransportQuota;
  private lanRelay?: ReturnType<typeof startLanRelay>;
  private readonly settings: TransportSettings;
  private readonly legacySelection: boolean;

  constructor(relay: string | TransportSettings, readonly mac: MagpieStateSnapshot['macInfo'],
    private readonly disk: IdentityStore, private readonly host: MagpieHost, private readonly relayProxy?: string,
    private readonly arena?: ReturnType<typeof createArenaCaller>,
    private readonly subscriptionReader?: () => Promise<Subscriptions>, private readonly subscriptionPush?: SubscriptionPush,
    private readonly modelTrace?: ReturnType<typeof createModelTraceCaller>, private readonly fingerprintPush?: SubscriptionPush,
    private readonly inspectionReports?: { read(after: number): ReturnType<typeof readModelTraceReports>; link(runId: string): Promise<string> }) {
    this.settings = typeof relay === 'string' ? new TransportSettings(dirname(disk.path), relay) : relay;
    this.disk.useTransport(bindingTransport(this.settings.resolve()));
    // Upgrades keep an already paired device on its existing relay until the user changes the transport.
    this.legacySelection = typeof relay === 'string' || this.disk.current.pairedMobiles.length > 0;
    if (host.bot) try {
      this.bot = new BotService({
        path: join(dirname(disk.path), 'mobile-bot-state.json'),
        host: { ...host, bot: host.bot },
        current: () => this.state,
        online: () => this.peers.size > 0,
        sample: () => this.refresh(),
        event: event => this.botEvent(event),
        chatEvent: event => this.chatEvent(event),
        inspectionReports: this.inspectionReports?.read,
        notify: async ({ subtitle, body }) => {
          if (process.platform !== 'darwin') return;
          const script = 'on run argv\n  display notification (item 2 of argv) with title "Magpie 管家" subtitle (item 1 of argv)\nend run';
          const child = Bun.spawn(['/usr/bin/osascript', '-e', script, '--', subtitle, body], { stdout: 'ignore', stderr: 'ignore' });
          if (await child.exited !== 0) throw new Error('osascript failed');
        },
        report: issue => { this.issue = issue; },
      });
    } catch { this.issue = '本机管家数据无法读取'; }
  }

  syncInspectionReports() {
    return this.bot?.syncInspectionReports() ?? Promise.resolve();
  }

  async inspectionReportLink(runId: string) {
    if (!this.inspectionReports || !this.modelTrace) throw new HostError('UNAVAILABLE', '请在本机开启模型指纹桥接。');
    const result = await this.modelTrace({ op: 'details', runId, after: Number.MAX_SAFE_INTEGER });
    if (!('run' in result) || result.run?.origin !== 'scheduled') throw new HostError('NOT_FOUND', '该巡检报告已过保留期或不存在。');
    return this.inspectionReports.link(runId);
  }

  private get transportSelected() { return this.settings.hasSelection || this.legacySelection; }

  start() {
    if (this.running) return;
    this.running = true;
    this.subscriptionPush?.start();
    this.bot?.start();
    this.fingerprintPush?.start();
    if (!this.transportSelected) return;
    const route = this.settings.resolve();
    try {
      if (route.embeddedPort) this.lanRelay = startLanRelay(route.embeddedPort);
      this.connect();
    } catch (error) {
      this.connectionIssue = error instanceof HostError ? error.message : stopped.message;
    }
  }
  stop() {
    this.running = false;
    this.subscriptionPush?.stop();
    this.fingerprintPush?.stop();
    this.bot?.stop();
    this.closeTransport();
    void this.lanRelay?.stop(true);
    this.lanRelay = undefined;
  }
  status() {
    const route = this.settings.resolve();
    const { embeddedPort, host, kind } = route;
    const hosts = lanHosts();
    const addressLost = embeddedPort && !hosts.includes(host);
    const { lanHost, lanPort, vpsUrl } = this.settings.preferences;
    return { connected: this.connected && !addressLost, hostname: this.mac.hostname, relay: host,
      transport: { selected: this.transportSelected, mode: kind, host, quota: this.quota, lanHost, lanPort, vpsUrl, vpsLatencyMs: this.vpsProbe?.relay === route.pairRelay ? this.vpsProbe.latencyMs : undefined, hasOfficialKey: !!this.settings.officialKey, lanHosts: hosts },
      issue: addressLost ? lanUnavailable : this.connectionIssue || this.issue,
      devices: this.disk.current.pairedMobiles.map(({ mobileId, deviceName, pairedAt }) => ({ mobileId, deviceName, subscriptionAccess: this.subscriptionReader ? { ...this.subscriptionAccess(mobileId), notificationsAvailable: Boolean(this.subscriptionPush) } : undefined,
        ...(this.seen.get(mobileId) ?? { online: false, lastSeenAt: pairedAt }) })) };
  }
  private vpsProbe?: Awaited<ReturnType<typeof probeVps>>;

  probeTransport(value: string) { return probeVps(value, this.relayProxy); }

  configureTransport(input: TransportDraft) {
    return this.serial.run(async () => {
      const previous = this.settings.resolve();
      const next = this.settings.draft(input);
      const route = this.settings.resolve(next);
      const scope = bindingTransport(route);
      const changed = bindingTransport(previous) !== scope;
      if (changed && this.disk.current.pairedMobiles.length && !input.confirmed) return { confirm: true } as const;
      if (route.kind === 'official') await verifyOfficialKey(route.connectRelay, next.officialKey!, this.relayProxy);
      const probe = route.kind === 'vps' ? await this.probeTransport(route.pairRelay) : undefined;
      const oldLan = this.lanRelay;
      const newLan = route.embeddedPort
        ? (oldLan?.port === route.embeddedPort ? oldLan : startLanRelay(route.embeddedPort)) : undefined;
      const reconnect = !this.transportSelected || changed || previous.connectRelay !== route.connectRelay || newLan !== oldLan ||
        (route.kind === 'official' && next.officialKey !== this.settings.officialKey);
      try { this.settings.save(next); }
      catch (error) {
        if (newLan !== oldLan) await newLan?.stop(true);
        throw error;
      }

      if (changed) {
        for (const { mobileId } of this.disk.current.pairedMobiles) {
          this.revokeSubscriptionPush(mobileId);
          this.revokeFingerprintPush(mobileId);
          this.event(mobileId, { method: 'transport.rebindRequired', params: {} });
          this.bot?.chat.stop(mobileId);
        }
        this.send({ type: 'mobile.authorizations', devices: [] });
      }
      const needsAuthorizationReset = this.disk.current.bindingTransport !== scope;
      this.lanRelay = newLan;
      try { this.disk.useTransport(scope); }
      finally {
        if (reconnect || needsAuthorizationReset) await this.closeTransport(!!oldLan && newLan !== oldLan);
        if (newLan !== oldLan) await oldLan?.stop(true);
      }
      if (probe) this.vpsProbe = probe;
      if (changed || needsAuthorizationReset) this.seen.clear();
      if (reconnect || needsAuthorizationReset) {
        this.connectionIssue = '';
        this.connect();
      }
      return { switched: changed, reconnected: reconnect || needsAuthorizationReset, status: this.status(), probe };
    });
  }
  createPairing(): Promise<Pairing> {
    return this.serial.run(async () => {
      if (!this.transportSelected) throw new HostError('UNAVAILABLE', '请先选择并保存连接方式');
      if (!this.connected) throw stopped;
      const route = this.settings.resolve();
      if (route.embeddedPort && !lanHosts().includes(route.host)) throw new HostError('UNAVAILABLE', lanUnavailable);
      const socket = this.socket;
      const secret = randomSecret();
      const hash = otpHash(relayClaimToken(secret));
      this.invitation = undefined;
      const register = (ttlSec: number, timeout: number) => new Promise<string | undefined>(resolve => {
        const requestId = randomId();
        const finish = (value?: string) => {
          clearTimeout(timer);
          this.waitingOtp = undefined;
          resolve(value);
        };
        const timer = setTimeout(finish, timeout);
        this.waitingOtp = { requestId, finish };
        this.send({ type: 'pair.registerOtp', ttlSec, requestId, otpHash: hash });
      });
      let expiresAt = await register(OTP_TTL, route.embeddedPort ? 4_000 : 2_000);
      // Older external relays silently ignore registrations with a TTL other than 60 seconds.
      if (!expiresAt && !route.embeddedPort && this.connected && this.socket === socket) {
        expiresAt = await register(60, 4_000);
      }
      if (!expiresAt || !this.connected || this.socket !== socket) throw stopped;
      this.invitation = { secret, hash, expires: Date.parse(expiresAt) };
      return { uri: createPairUri({ v: 1, relay: route.pairRelay, macId: this.mac.macId, otp: secret,
        pub: xPublicKey(this.disk.current.exchangeKey), name: this.mac.hostname }), expiresAt };
    });
  }
  unbind(macDeviceId: string): Promise<void> {
    return this.serial.run(() => {
      if (!this.disk.current.pairedMobiles.some(({ mobileId }) => mobileId === macDeviceId)) throw new HostError('NOT_FOUND', '设备已经解绑');
      this.disk.remove(macDeviceId);
      this.revokeSubscriptionPush(macDeviceId);
      this.revokeFingerprintPush(macDeviceId);
      this.event(macDeviceId, { method: 'device.unbound', params: {} });
      this.revoke(macDeviceId);
    });
  }
  requestBot(action: BotAction, requestId?: string, owner?: string): Promise<RpcResult> {
    if (!this.bot) return Promise.reject(new HostError('UNAVAILABLE', '本机管家不可用，请在 Mac 上检查插件和状态文件'));
    return this.bot.request(action, requestId, owner);
  }

  desktopChatUpdates(epoch: string | null, after: number) {
    if (!this.bot) throw new HostError('UNAVAILABLE', '本机管家不可用，请检查插件。');
    const first = this.desktopChatEvents[0]?.seq ?? this.desktopChatHead + 1;
    const reset = epoch !== this.desktopChatEpoch || after < first - 1 || after > this.desktopChatHead;
    return { epoch: this.desktopChatEpoch, head: this.desktopChatHead, reset, alertRevision: this.desktopAlertRevision,
      events: reset ? [] : this.desktopChatEvents.filter(item => item.seq > after).map(item => item.event) };
  }

  botQuotaDetail(accountPin: string) {
    if (!this.bot) throw new HostError('UNAVAILABLE', '本机管家不可用，请检查插件。');
    return this.bot.quotaDetail(accountPin);
  }

  private chatEvent(event: BotChatEvent) {
    this.desktopChatEvents.push({ seq: ++this.desktopChatHead, event });
    if (this.desktopChatEvents.length > 128) this.desktopChatEvents.shift();
    for (const [mobileId, peer] of this.peers) if (peer.chat) this.event(mobileId, { method: 'bot.chat.event', params: event });
  }

  private botEvent(event: BotEvent) {
    if (event.kind === 'conversation.cleared' ||
      ((event.kind === 'message.appended' || event.kind === 'message.updated') && event.message.role === 'system_alert')) {
      this.desktopAlertRevision = event.revision;
    }
    for (const [mobileId, peer] of this.peers) if (peer.bot) this.event(mobileId, { method: 'bot.event', params: event });
    if (!this.state || JSON.stringify(this.state.botSummary) === JSON.stringify(event.summary)) return;
    const revision = this.state.revision + 1;
    this.state = { ...this.state, botSummary: event.summary, revision };
    for (const mobileId of this.peers.keys()) this.event(mobileId, {
      method: 'state.sync', params: { patch: { botSummary: event.summary }, revision },
    });
  }

  private revokeSubscriptionPush(mobileId: string) {
    try { this.subscriptionPush?.revoke(mobileId); }
    catch { this.issue = '后台通知撤销等待重试'; }
  }
  private revokeFingerprintPush(mobileId: string) {
    try { this.fingerprintPush?.revoke(mobileId); }
    catch { this.issue = '模型指纹后台通知撤销等待重试'; }
  }

  private async modelTracePushAction(mobileId: string, action: Extract<Action, { method: `modelTrace.push${string}` }>): Promise<RpcResult> {
    const push = this.fingerprintPush;
    if (action.method === 'modelTrace.pushStatus') return { modelTracePush: { available: Boolean(push), enabled: Boolean(push?.enabled(mobileId)) } };
    if (!push) throw new HostError('UNAVAILABLE', '本机模型指纹后台推送暂不可用。');
    if (action.method === 'modelTrace.push') {
      await push.register(mobileId, action.params.capability);
      return { modelTracePush: { available: true, enabled: push.enabled(mobileId) } };
    }
    const expiresAt = Date.now() + 120_000;
    const { signingKey } = this.disk.current;
    const nonce = pushTicketNonce(mobileId, action.params.tokenHash, expiresAt, 'modeltrace');
    return { quotaPushTicket: { mobileId, ticket: { expiresAt, publicKey: signingPublicKey(signingKey),
      signature: signRelayChallenge(signingKey, this.mac.macId, nonce) } } };
  }

  private subscriptionAccess(mobileId: string): SubscriptionAccess {
    const device = this.disk.current.pairedMobiles.find(entry => entry.mobileId === mobileId);
    const shared = Boolean(this.subscriptionReader && device?.shareSubscriptions);
    const notificationsAllowed = Boolean(shared && device?.quotaNotifications && this.subscriptionPush);
    let notificationsEnabled = false;
    try { notificationsEnabled = notificationsAllowed && this.subscriptionPush!.enabled(mobileId); }
    catch { this.issue = '本机后台通知授权暂不可用'; }
    return { shared, notificationsAllowed, notificationsEnabled };
  }
  setSubscriptionAccess(mobileId: string, shared: boolean, notifications: boolean): Promise<SubscriptionAccess> {
    return this.serial.run(() => {
      if (!this.subscriptionReader || (notifications && !this.subscriptionPush)) {
        throw new HostError('UNAVAILABLE', '当前插件未配置此功能');
      }
      if (!this.disk.setSubscriptionAccess(mobileId, { shareSubscriptions: shared, quotaNotifications: shared && notifications })) {
        throw new HostError('NOT_FOUND', '设备已经解绑');
      }
      if (!shared || !notifications) this.revokeSubscriptionPush(mobileId);
      const access = this.subscriptionAccess(mobileId);
      // Older apps reject unknown events without advancing the channel sequence.
      if (this.peers.get(mobileId)?.subscriptionAware) this.event(mobileId, { method: 'subscriptions.access', params: access });
      return access;
    });
  }
  private async runSubscriptionAction(mobileId: string, action: Extract<Action, { method: `subscriptions.${string}` }>): Promise<RpcResult> {
    const access = this.subscriptionAccess(mobileId);
    switch (action.method) {
      case 'subscriptions.status': return { subscriptionAccess: access };
      case 'subscriptions.read': {
        if (!access.shared || !this.subscriptionReader) throw new HostError('FORBIDDEN', '请在电脑上为这台手机开启订阅额度');
        return { subscriptions: await this.subscriptionReader() };
      }
      case 'subscriptions.pushTicket': {
        if (!access.notificationsAllowed) throw new HostError('FORBIDDEN', '请在电脑上开启后台通知');
        const expiresAt = Date.now() + 120_000;
        const { signingKey } = this.disk.current;
        return { quotaPushTicket: { mobileId, ticket: { expiresAt, publicKey: signingPublicKey(signingKey),
          signature: signRelayChallenge(signingKey, this.mac.macId, pushTicketNonce(mobileId, action.params.tokenHash, expiresAt)) } } };
      }
      case 'subscriptions.push': {
        if (action.params.capability && !access.notificationsAllowed) throw new HostError('FORBIDDEN', '请在电脑上开启后台通知');
        await this.subscriptionPush?.register(mobileId, action.params.capability);
        return { subscriptionAccess: this.subscriptionAccess(mobileId) };
      }
    }
  }
  private connect() {
    if (!this.running || !this.transportSelected) return;
    const { connectRelay, kind } = this.settings.resolve();
    if (kind === 'official' && !this.settings.officialKey) {
      this.connectionIssue = keyIssues.key_required;
      return;
    }
    const endpoint = `${connectRelay}/ws/mac/${this.mac.macId}`;
    // Bun supports CONNECT options beyond the standard WebSocket constructor.
    const RelaySocket = WebSocket as typeof WebSocket & { new (url: string, options: Bun.WebSocketOptions): WebSocket };
    const socket = this.relayProxy && endpoint.startsWith('wss:') ? new RelaySocket(endpoint, { proxy: this.relayProxy }) : new RelaySocket(endpoint);
    this.socket = socket;
    // A silent network change may never deliver a close event. Bound both
    // the initial connection and the lifetime of an unresponsive relay.
    const terminate = () => (socket as WebSocket & { terminate(): void }).terminate();
    let waiting = false;
    const watchdog = setInterval(() => {
      if (this.socket !== socket) return clearInterval(watchdog);
      if (waiting || socket.readyState !== WebSocket.OPEN || !this.connected) return terminate();
      waiting = true;
      try { socket.ping(); } catch { terminate(); }
    }, 15_000);
    socket.addEventListener('pong', () => { waiting = false; });
    socket.addEventListener('close', () => clearInterval(watchdog));
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket || typeof data !== 'string') return;
      try { this.receive(JSON.parse(data)); } catch { /* Ignore malformed relay traffic. */ }
    };
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      const failure = relayKeyFailure(code);
      this.connectionIssue = failure && kind === 'official' ? keyIssues[failure]
        : kind === 'vps' ? '自建中继不可达'
        : kind === 'lan' ? '中继暂未连接，请检查连接设置' : '官方中继不可达';
      this.disconnected();
      if (this.running && !failure) this.reconnect = setTimeout(() => this.connect(), 750);
    };
  }
  private closeTransport(drain = false) {
    clearTimeout(this.reconnect);
    const socket = this.socket;
    // Let the embedded relay forward the queued rebind event before stopping its listener.
    const closed = drain && socket?.readyState === WebSocket.OPEN ? new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 1_000);
      socket.addEventListener('close', () => { clearTimeout(timer); resolve(); }, { once: true });
    }) : undefined;
    this.socket = undefined;
    socket?.close();
    this.disconnected();
    return closed;
  }
  private disconnected() {
    this.connected = false;
    this.quota = undefined;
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
        this.connectionIssue = '';
        this.connected = true;
        this.send({ type: 'mobile.authorizations', devices: this.disk.current.pairedMobiles.map(({ mobileId, authHash }) => ({ mobileId, authHash })) });
        break;
      case 'relay.keyRequired': {
        const { kind, connectRelay } = this.settings.resolve();
        if (kind !== 'official' || connectRelay !== this.settings.officialRelay) break;
        const key = this.settings.officialKey;
        if (key) this.send({ type: 'relay.useKey', key });
        else this.connectionIssue = keyIssues.key_required;
        break;
      }
      case 'relay.quota':
        if (this.connected && this.settings.resolve().kind === 'official') {
          this.quota = { usedBytes: control.usedBytes, quotaBytes: control.quotaBytes };
        }
        break;
      case 'relay.quotaExceeded':
        this.connectionIssue = keyIssues.quota_exceeded;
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
    const socket = this.socket;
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
    if (!this.connected || this.socket !== socket) return;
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
    // Authenticated and sequenced, but never waits for a host operation.
    if (action.method === 'connection.probe') {
      this.reply(mobileId, existing, id, { result: { ok: true } });
      return;
    }
    if (isSubscriptionAction(action)) {
      existing.subscriptionAware = true;
      void this.serial.run(async () => {
        if (this.peers.get(mobileId) !== existing) return;
        try { this.reply(mobileId, existing, id, { result: await this.runSubscriptionAction(mobileId, action) }); }
        catch (error) {
          this.reply(mobileId, existing, id, { error: error instanceof HostError ? { code: error.code, message: error.message } : fallback });
        }
      }).catch(() => { this.issue = '读取订阅额度失败'; });
      return;
    }
    if (action.method === 'modelTrace.pushStatus' || action.method === 'modelTrace.pushTicket' || action.method === 'modelTrace.push') {
      void this.serial.run(async () => {
        if (this.peers.get(mobileId) !== existing) return;
        try { this.reply(mobileId, existing, id, { result: await this.modelTracePushAction(mobileId, action) }); }
        catch (error) { this.reply(mobileId, existing, id, { error: error instanceof HostError ? { code: error.code, message: error.message } : fallback }); }
      }).catch(() => { this.issue = '模型指纹通知授权未完成'; });
      return;
    }
    if (action.method === 'modelTrace.request') {
      if (!this.modelTrace || (existing.modelTracePending ?? 0) >= 3) {
        this.reply(mobileId, existing, id, { error: this.modelTrace
          ? { code: 'CONFLICT', message: 'Mac 巡检插件繁忙，请稍后重试。' }
          : { code: 'UNAVAILABLE', message: '请在 Mac 开启模型指纹插件。' } });
        return;
      }
      existing.modelTracePending = (existing.modelTracePending ?? 0) + 1;
      void this.modelTrace(action.params).then(modelTrace => {
        this.reply(mobileId, existing, id, { result: { modelTrace } });
        if (['apply', 'restore', 'guardStop'].includes(action.params.op)) void this.refresh().catch(() => {});
      }).catch(error => {
        this.reply(mobileId, existing, id, { error: error instanceof HostError ? { code: error.code, message: error.message } : fallback });
      }).finally(() => { existing.modelTracePending = (existing.modelTracePending ?? 1) - 1; });
      return;
    }
    if (action.method === 'modelTrace.summary') {
      this.reply(mobileId, existing, id, { result: { modelTraceSummary: { available: false } } });
      return;
    }
    if (action.method === 'arena.request') {
      if (!this.arena || (existing.arenaPending ?? 0) >= 4) {
        this.reply(mobileId, existing, id, { error: { code: 'UNAVAILABLE', message: '竞技场连接暂不可用，请稍后重试。' } });
        return;
      }
      existing.arenaPending = (existing.arenaPending ?? 0) + 1;
      void this.arena(mobileId, action.params).then(arena => {
        this.reply(mobileId, existing, id, { result: { arena } });
      }).catch(() => this.reply(mobileId, existing, id, { error: fallback })).finally(() => {
        existing.arenaPending = (existing.arenaPending ?? 1) - 1;
      });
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
    if (action.method === 'quota.usage' || action.method === 'provider.models.get') {
      void this.host.execute(action).then(result => this.reply(mobileId, existing, id, { result })).catch(error => {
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
            this.revokeSubscriptionPush(mobileId);
            this.revokeFingerprintPush(mobileId);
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
        const { kind, host } = this.settings.resolve();
        const next = { ...observed, revision,
          ...(this.subscriptionReader ? { subscriptionsSupported: true as const } : {}), botSummary: this.bot?.store.cursor().summary,
          transport: { kind, host, quota: this.quota } };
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
