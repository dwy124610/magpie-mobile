import { accountRef, allowedQuotas, BOT_CATALOG_BYTES, botConfigSchema, botReadOrder, botStateSchema, isBotSnapshotPreset, randomId } from '@magpie-mobile/protocol';
import type { ActionParams, BotAction, BotChatEvent, BotConfigPatch, BotEvent, BotMessage, BotMutation, BotOutcome, BotReceipt, BotState, BotTarget, RpcResult } from '@magpie-mobile/protocol';
import { inspectionReportMessageId } from '@magpie-mobile/protocol';
import type { readModelTraceReports } from '../modelTrace';
import { Serial } from '../atomic';
import { HostError } from '../hostContract';
import type { BotHost, MagpieHost } from '../hostContract';
import { assistantResult, BOT_UPSTREAM_TIMEOUT_MS, BotUpstreamError, runAgent, targetFor } from './agent';
import { advise, availableCard, coolingSeats, selectableModels, speedCard, speedTargets, traceCard } from './advisor';
import { BotChat } from './chat';
import { BotAttachments } from './attachments';
import { DESKTOP_CHAT_ID, DESKTOP_OWNER } from './desktopChat';
import type { Harness } from './harness';
import { applyInspection, inspectionNotification } from './monitor';
import { addMessage, amendMessage, approvalCard, BOT_APPROVAL_MS, BotStore } from './store';
import type { BotData } from './store';
import { choiceCard, explicitRefresh, explicitSpeed, modelSafeText, References } from './tools';
import type { BotWrite, BoundAction, Snapshot, SpeedScope } from './types';
import { destructive, planDiffs, prepareWrite, readback, resetChoices } from './writes';
import type { PreparedWrite } from './writes';

const pollMs = 30_000;
const reportClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
type Body = Omit<BotMessage, 'id' | 'createdAt' | 'order' | 'role'>;
const safeError = (error: unknown) => error instanceof HostError ? modelSafeText(error.message, 300) : '本机未完成操作，请刷新对应业务页后检查';

type BotServiceOptions = {
  path: string;
  host: MagpieHost & { bot: BotHost };
  current: () => Snapshot | undefined;
  online?: () => boolean;
  sample: () => Promise<Snapshot>;
  event: (event: BotEvent) => void;
  chatEvent?: (event: BotChatEvent) => void;
  harness?: Harness;
  notify?: (notice: NonNullable<ReturnType<typeof inspectionNotification>>) => Promise<void>;
  inspectionReports?: (after: number) => ReturnType<typeof readModelTraceReports>;
  now?: () => number;
  report?: (issue: string) => void;
};

export class BotService {
  readonly store: BotStore;
  readonly chat: BotChat;
  private readonly attachments: BotAttachments;
  private attachmentCleanup?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly bot: BotHost;
  private readonly writes = new Serial();
  private readonly confirming = new Map<string, Promise<BotOutcome>>();
  private readonly jobs = new Set<string>();
  private lastInspection = -Infinity;
  private tick?: ReturnType<typeof setInterval>;
  private expiration?: ReturnType<typeof setTimeout>;
  private running = false;
  private reportRead?: Promise<void>;

  constructor(private readonly options: BotServiceOptions) {
    this.now = options.now ?? Date.now;
    this.bot = options.host.bot;
    this.store = new BotStore(options.path, this.now);
    this.attachments = new BotAttachments(options.path, ref =>
      this.store.current.turns.some(turn => turn.chatId === ref.chatId && turn.userId === ref.messageId), this.now);
    this.chat = new BotChat({ store: this.store, attachments: this.attachments, host: this.bot, now: this.now, snapshot: async () => this.snapshot(),
      event: event => options.chatEvent?.(event), report: options.report, harness: options.harness,
      validate: (target, snapshot) => this.validateTarget(target, snapshot),
      write: (id, action, signal, waiting) => this.writeChat(id, action, signal, waiting),
      refresh: async (providerId, signal) => {
        signal.throwIfAborted();
        await this.options.host.execute({ method: 'quota.refresh', params: { providerId } });
        return this.options.sample();
      },
      probe: (id, scope, signal) => this.probe(id, scope, {}, signal),
    });
    this.store.subscribe(event => {
      options.event(event);
      if (event.kind === 'config.updated') {
        if (event.config.enabled) this.lastInspection = -Infinity;
        this.timers();
      }
      this.scheduleExpiration();
    });
  }

  start() {
    if (this.running) return;
    this.running = true;
    const cleanup = () => void this.attachments.collect().catch(() => this.options.report?.('未能完成附件回收'));
    cleanup();
    this.attachmentCleanup = setInterval(cleanup, 5 * 60_000);
    this.timers();
    this.scheduleExpiration();
  }
  stop() {
    this.running = false;
    clearInterval(this.attachmentCleanup);
    this.chat.stop();
    this.timers();
    clearTimeout(this.expiration);
  }
  private timers() {
    const enabled = this.running && this.store.current.config.enabled;
    if (!enabled) {
      clearInterval(this.tick);
      this.tick = undefined;
    } else if (!this.tick) {
      const tick = () => {
        void this.syncInspectionReports().catch(() => this.options.report?.('暂时无法读取模型指纹巡检报告'));
        if (!this.options.online?.() && this.now() - this.lastInspection >= pollMs) {
          void this.options.sample().catch(() => this.options.report?.('无法读取管家的巡检状态'));
        }
      };
      this.tick = setInterval(tick, pollMs);
      tick();
    }
  }
  syncInspectionReports(): Promise<void> {
    const read = this.options.inspectionReports;
    if (!read || !this.running || !this.store.current.config.enabled) return Promise.resolve();
    this.reportRead ??= this.readInspectionReports(read).finally(() => { this.reportRead = undefined; });
    return this.reportRead;
  }

  private async readInspectionReports(read: NonNullable<BotServiceOptions['inspectionReports']>) {
    let after = this.store.current.modelTraceReportCursor ?? 0;
    while (this.running && this.store.current.config.enabled) {
      const page = await read(after);
      if (!page?.reports.length || !this.running || !this.store.current.config.enabled) return;
      for (const report of page.reports) {
        if (report.sequence <= after) continue;
        if (!this.running || !this.store.current.config.enabled) return;
        const id = inspectionReportMessageId(report.runId);
        const metrics = report.comparison === 'compared'
          ? [{ label: '已恢复', value: String(report.counts.restored) },
            { label: '新增 Luna 降智', value: String(report.counts.newLuna) },
            { label: '持续 Luna 降智', value: String(report.counts.continuing) }]
          : [{ label: '状态', value: report.status === 'completed' ? '暂无可对比结果' : '本轮未完成' },
            { label: 'Luna 降智', value: String(report.results.find(result => result.status === 'luna')?.count ?? 0) }];
        const time = reportClock.format(report.startedAt);
        const exists = this.store.current.messages.some(message => message.id === id);
        this.store.edit(data => {
          data.modelTraceReportCursor = report.sequence;
          if (!exists) addMessage(data, { role: 'system_alert', status: 'done', card: {
            cardType: 'insight', topic: 'trace_diagnosis', title: 'ChatGPT 巡检报告',
            sections: [{ heading: time + ' · ' + report.accounts + ' 个账号', rows: metrics }],
          } }, report.finishedAt, id);
          return true;
        });
        after = report.sequence;
        if (!exists && this.store.current.config.macSystemNotify && this.options.notify) {
          const body = metrics.map(({ label, value }) => label + ' ' + value).join(' · ');
          void this.options.notify({ subtitle: 'ChatGPT 巡检报告 · ' + time, body })
            .catch(() => this.options.report?.('未能发送 Mac 巡检报告通知'));
        }
      }
      if (!page.nextAfter || page.nextAfter !== after) return;
    }
  }

  private scheduleExpiration() {
    clearTimeout(this.expiration);
    if (!this.running) return;
    const at = Math.min(...this.store.current.approvals.filter(item => item.status === 'pending').map(item => item.expiresAt));
    if (Number.isFinite(at)) {
      this.expiration = setTimeout(() => {
        try { this.store.expire(); } catch { this.options.report?.('未能保存确认到期状态'); }
      }, Math.max(0, at - this.now()));
    }
  }
  observe(snapshot: Snapshot, force = false) {
    this.recoverChatWrites(snapshot);
    const now = this.now();
    if (!this.store.current.config.enabled || (!force && now - this.lastInspection < pollMs)) return;
    const previousOrder = this.store.current.lastOrder;
    try {
      applyInspection(this.store, snapshot, this.bot.capabilities, now);
      this.lastInspection = now;
    } catch {
      this.options.report?.('未能完成管家巡检');
      return;
    }
    if (!this.options.notify || !this.store.current.config.macSystemNotify || this.store.current.lastOrder === previousOrder) return;
    const alerts = this.store.legacyMessages().flatMap(message => message.card?.cardType === 'alert' &&
      message.card.status === 'active' && botReadOrder(message) > previousOrder ? [message.card] : []);
    const notice = inspectionNotification(alerts);
    if (notice) void this.options.notify(notice).catch(() => this.options.report?.('未能发送 Mac 系统通知'));
  }
  private snapshot() {
    return this.options.current() ?? this.options.sample();
  }

  state(snapshot = this.options.current()): BotState {
    const config = this.store.current.config;
    const catalog = snapshot ? selectableModels(snapshot, this.bot.models(), this.now()) : [];
    const favorite = (id: string) => id === config.primaryModel || id === config.fallbackModel ? 1 : 0;
    const models: typeof catalog = [];
    let left = BOT_CATALOG_BYTES - 2;
    for (const model of catalog.sort((a, b) => favorite(b.id) - favorite(a.id))) {
      left -= bytes(model) + 1;
      if (left < 0) break;
      models.push(model);
    }
    return botStateSchema.parse({ ...this.store.cursor(), config, models, messages: this.store.legacyMessages() });
  }

  async request(action: BotAction, requestId?: string, owner?: string): Promise<RpcResult> {
    this.store.expire();
    switch (action.method) {
      case 'bot.getState': return { botState: this.state(await this.snapshot()) };
      case 'bot.configure': return { botState: await this.configure(action.params) };
      case 'bot.selfTest': return { botSelfTest: await this.selfTest(action.params) };
      case 'bot.ask': return { botReceipt: await this.ask(action.params, requestId) };
      case 'bot.runQuickAction': return { botReceipt: await this.runQuick(action.params) };
      case 'bot.confirmAction': return { botOutcome: await this.confirm(action.params) };
      case 'bot.markRead': return { botCursor: this.store.markRead(action.params.upToMessageId) };
      case 'bot.clear': return { botCursor: this.store.clear() };
      case 'bot.chat': return { botChat: await this.chat.request(action.params, requestId, owner) };
      case 'bot.attachment': {
        const params = action.params;
        if (owner === DESKTOP_OWNER && params.kind === 'read' && params.chatId === DESKTOP_CHAT_ID) {
          const turn = this.store.current.turns.find(turn => turn.userId === params.messageId);
          if (turn) return { botAttachment: await this.attachments.request({ ...params, chatId: turn.chatId }, owner) };
        }
        return { botAttachment: await this.attachments.request(params, owner ?? 'local') };
      }
    }
  }

  async quotaDetail(accountPin: string) {
    const snapshot = await this.snapshot();
    const account = allowedQuotas(snapshot).find(item => item.accountPin === accountPin);
    if (!account) throw new HostError('NOT_FOUND', '这条额度记录已不可用，请刷新后再试。');
    return { account, capturedAt: snapshot.capturedAt };
  }

  private validateTarget(target: BotTarget, snapshot: Snapshot) {
    const provider = target.model.split('/')[0];
    if (snapshot.allowedProvider && provider !== snapshot.allowedProvider) throw new HostError('FORBIDDEN', '所选模型超出供应商白名单');
    const match = this.bot.models().find(model => model.id === target.model);
    if (!match || (target.accountPin && !match.accounts.some(seat => seat.accountPin === target.accountPin))) {
      throw new HostError('NOT_FOUND', '找不到所选模型或账号，请刷新候选列表');
    }
    const seats = new Set(match.accounts.map(seat => seat.accountPin));
    const possible = allowedQuotas(snapshot).filter(q => q.providerId === provider && seats.has(q.accountPin) && q.enabled &&
      q.signInStatus === 'ok' && (!target.accountPin || q.accountPin === target.accountPin));
    if (!possible.length) throw new BotUpstreamError('所选账号已停用或需要重新登录', false);
    if (possible.every(q => coolingSeats(snapshot, q, target.model, this.now()).length > 0)) {
      throw new BotUpstreamError('所选模型的账号正在冷却', true);
    }
  }
  private async configure(patch: BotConfigPatch): Promise<BotState> {
    const targetsChanged = ['primaryModel', 'fallbackModel', 'primaryAccountPin', 'fallbackAccountPin'].some(key => Object.hasOwn(patch, key));
    const snapshot = await this.snapshot();
    this.store.edit(data => {
      const { rules, ...fields } = patch;
      const merged = { ...data.config, ...fields, rules: { ...data.config.rules, ...rules } };
      for (const slot of ['primary', 'fallback'] as const) {
        const model = `${slot}Model` as const;
        const pin = `${slot}AccountPin` as const;
        if ((fields[model] !== undefined && fields[model] !== data.config[model] && fields[pin] === undefined) || !merged[model]) delete merged[pin];
        if (merged[model] === null) delete merged[model];
        if (merged[pin] === null) delete merged[pin];
      }
      const next = botConfigSchema.parse(merged);
      if (snapshot && targetsChanged) for (const slot of ['primary', 'fallback'] as const) {
        const target = targetFor(next, slot);
        if (target && (patch[`${slot}Model`] !== undefined || patch[`${slot}AccountPin`] !== undefined)) this.validateTarget(target, snapshot);
      }
      if (JSON.stringify(data.config) === JSON.stringify(next)) return false;
      data.config = next;
      return true;
    });
    return this.state(snapshot);
  }
  private async selfTest({ slot, target }: ActionParams<'bot.selfTest'>): Promise<NonNullable<RpcResult['botSelfTest']>> {
    const selected = target ?? targetFor(this.store.current.config, slot);
    if (!selected) throw new HostError('BAD_REQUEST', '请选择要试测的模型');
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
      this.validateTarget(selected, await this.snapshot());
      const response = await this.bot.complete(selected, { messages: [{ role: 'user', content: 'Reply with OK.' }], stream: false, max_tokens: 32 }, BOT_UPSTREAM_TIMEOUT_MS);
      assistantResult(response);
      return { ok: true, target: selected, latencyMs: elapsed() };
    } catch (error) {
      return { ok: false, target: selected, latencyMs: elapsed(), errorText: safeError(error) };
    }
  }
  private schedule(id: string, operation: () => Promise<unknown>) {
    this.jobs.add(id);
    setTimeout(() => {
      void operation().catch(error => {
        this.finish(id, { status: 'failed', text: safeError(error) });
      }).catch(() => this.options.report?.('未能保存管家的办理结果')).finally(() => { this.jobs.delete(id); });
    }, 0);
  }
  private finish(id: string, result: Body, bindings: BoundAction[] = []) {
    this.store.edit(data => {
      const updated = amendMessage(data, id, result);
      if (!updated) return false;
      if (bindings.length) {
        data.actions = data.actions.filter(entry => entry.messageId !== id);
        data.actions.push({ messageId: id, bindings });
      }
      return true;
    });
  }
  private busy() {
    if (this.jobs.size + this.chat.activeCount >= 5) throw new HostError('CONFLICT', '有多项任务正在办理，请稍后再试');
  }

  private async ask(params: ActionParams<'bot.ask'>, requestId?: string): Promise<BotReceipt> {
    const snapshot = await this.snapshot();
    const catalog = this.bot.models();
    const context = this.store.current.messages.find(message => message.id === params.messageId)?.context;
    if (params.messageId && !this.store.current.messages.some(message => message.id === params.messageId)) {
      throw new HostError('NOT_FOUND', '这张卡已经离开最近消息，重新打开管家再试');
    }
    const refs = new References(snapshot, catalog, context);
    const { scope = {}, ambiguity } = refs.requestedScope(params.text);
    const scopedAccount = allowedQuotas(snapshot).find(quota => quota.accountPin === scope.accountPin);
    const selected = scopedAccount ? accountRef(scopedAccount, context?.window, scope.model) : context;
    const alternative = /(?:还有|哪个|哪[些个]|谁|找个).{0,16}(?:能用|可用|能接|有额度)|(?:找|推荐|查看).{0,10}(?:备用号|替代账号)/i.test(params.text) &&
      !/停用|删除|启用|改成|设为|改为|关闭|开启/.test(params.text);
    const historical = /慢|卡顿|首跳|报错原因|为什么失败/.test(params.text) && !/改|停用|删除|启用|修复/.test(params.text);
    const live = !params.preset && explicitSpeed(params.text);
    const refresh = !params.preset && explicitRefresh(params.text);
    let result: { card?: BotMessage['card']; bindings?: BoundAction[]; text?: string } | undefined;
    if (params.preset) result = advise(params.preset, snapshot, catalog, this.store.current, this.bot.capabilities, this.now());
    else if (ambiguity && (alternative || live || refresh)) {
      result = { text: `你指的是哪个对象？${ambiguity.map(entry => `${entry.label.slice(0, 80)}（${entry.ref.toUpperCase()}）`).join('、').slice(0, 950)}` };
    } else if (alternative) result = availableCard(snapshot, catalog, this.now(), selected, scope);
    else if (refresh && !scope.providerId) result = { text: '请选择要刷新的供应商。' };
    if (!result) this.busy();

    // The phone renders these read-only cards from its existing snapshot using the RPC ID.
    const answerId = !params.messageId && isBotSnapshotPreset(params.preset) ? requestId : undefined;
    let message!: BotMessage;
    this.store.edit(data => {
      addMessage(data, { role: 'user', status: 'done', text: modelSafeText(params.text).trim() || '提出了一个问题' }, this.now());
      if (answerId && data.messages.some(item => item.id === answerId)) throw new HostError('CONFLICT', '该查询已提交');
      message = addMessage(data, { role: 'assistant', status: result ? 'done' : 'working',
        text: result?.text ?? (result ? undefined : live ? '正在测速，可继续处理其他事项。' : '正在办理'), card: result?.card,
        context: selected }, this.now(), answerId);
      if (result?.bindings?.length) data.actions.push({ messageId: message.id, bindings: result.bindings });
      return true;
    });
    if (result) return { status: 'completed', messageId: message.id };
    this.schedule(message.id, async () => {
      if (live) return this.probe(message.id, scope);
      if (historical) return this.finish(message.id, { status: 'done', card: traceCard(await this.bot.traces()), text: undefined });
      if (refresh && scope.providerId) {
        await this.options.host.execute({ method: 'quota.refresh', params: { providerId: scope.providerId } });
        const next = await this.options.sample();
        const result = advise('quotas', next, this.bot.models(), this.store.current, this.bot.capabilities, this.now(), scope);
        return this.finish(message.id, { status: 'done', card: result.card, text: undefined });
      }
      let lastRead: ReturnType<typeof advise> | undefined;
      const response = await runAgent(this.store.current.config, params.text, refs,
        async (target, payload, timeout) => {
          this.validateTarget(target, await this.snapshot());
          return this.bot.complete(target, payload, timeout);
        }, async request => {
          if (request.preset === 'trace') lastRead = { card: traceCard(await this.bot.traces()) };
          else {
            let snapshot = await this.snapshot();
            if (request.refresh && request.scope.providerId) {
              await this.options.host.execute({ method: 'quota.refresh', params: { providerId: request.scope.providerId } });
              snapshot = await this.options.sample();
            }
            lastRead = advise(request.preset, snapshot, this.bot.models(), this.store.current, this.bot.capabilities, this.now(), request.scope);
          }
          return this.modelFacts(lastRead.card, refs);
        });
      const origin = { servedModel: response.servedModel, fallbackUsed: response.fallbackUsed };
      if (response.speed) return this.probe(message.id, response.speed, origin);
      if (response.intent?.kind === 'write') return this.beginNaturalWrite(message.id, response.intent.action, origin);
      if (response.intent?.kind === 'question') {
        const { text, choices } = response.intent;
        if (choices?.length) {
          const result = choiceCard(text, choices.map(choice => ({ ...choice, label: `办理 · ${choice.label}`.slice(0, 160) })));
          return this.finish(message.id, { ...origin, status: 'done', text: undefined, card: result.card }, result.bindings);
        }
        return this.finish(message.id, { ...origin, status: 'done', text });
      }
      this.finish(message.id, { ...origin, status: 'done', text: response.text || (lastRead ? undefined : '已完成查询'), card: lastRead?.card }, lastRead?.bindings);
    });
    return { status: 'queued', messageId: message.id };
  }

  private modelFacts(card: NonNullable<BotMessage['card']>, refs: References) {
    const project = (value: unknown): unknown => typeof value === 'string' ? refs.userText(value)
      : Array.isArray(value) ? value.map(project) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !['id', 'accountPin', 'actions', 'applyAction'].includes(key)).map(([key, item]) => [key, project(item)]))
      : value;
    return project(card);
  }

  private async probe(id: string, scope: SpeedScope, reply: Partial<Body> = {}, signal?: AbortSignal) {
    const snapshot = await this.snapshot();
    if (snapshot.allowedProvider && scope.providerId && scope.providerId !== snapshot.allowedProvider) {
      throw new HostError('FORBIDDEN', '测速范围超出供应商白名单');
    }
    const targets = speedTargets(snapshot, this.bot.models(), scope).slice(0, 40);
    if (!targets.length) throw new HostError('UNAVAILABLE', '当前范围没有受支持的测速账号');
    const items: BotData['speeds'][number]['items'] = [];
    for (const { quota, model } of targets) {
      signal?.throwIfAborted();
      if (!this.store.current.messages.some(message => message.id === id)) return;
      const base = { accountPin: quota.accountPin, displayLabel: accountRef(quota).displayLabel, model };
      try {
        const result = await this.bot.probe({ accountPin: quota.accountPin, model });
        items.push(result.ok && result.latencyMs !== undefined ? { ...base, ok: true, latencyMs: result.latencyMs }
          : { ...base, ok: false, errorText: result.errorText || '宿主未确认有效的测速结果' });
      } catch (error) {
        items.push({ ...base, ok: false, errorText: safeError(error) });
      }
    }
    const sample = { at: new Date(this.now()).toISOString(), items };
    const result = speedCard([], scope, !snapshot.allowedProvider, sample);
    this.store.edit(data => {
      if (!amendMessage(data, id, { ...reply, status: 'done', text: undefined, card: result.card })) return false;
      data.speeds.push(sample);
      data.actions = data.actions.filter(entry => entry.messageId !== id);
      // Re-measuring is a new explicit action, with a new ID on the same card.
      data.runs = data.runs.filter(entry => entry.messageId !== id);
      if (result.bindings?.length) data.actions.push({ messageId: id, bindings: result.bindings });
      return true;
    });
  }

  private async writeChat(id: string, action: BotWrite, signal: AbortSignal, waiting: (value: boolean) => void) {
    const snapshot = await this.options.sample();
    signal.throwIfAborted();
    const selected = this.selectReset(snapshot, action);
    if (selected.windows) return { state: 'needs_scope', question: '要使用重置卡，请明确指定窗口。', windows: selected.windows.map(window => window.label) };
    const command = selected.action!;
    const prepared = prepareWrite(snapshot, command, this.bot.capabilities, this.now());
    if (!destructive(command)) {
      const status = await this.execute(id, command, {}, undefined, { signal, preview: prepared.preview });
      return this.chatOutcome(id, status);
    }
    this.openApproval(id, command, prepared, {});
    const approval = this.store.current.approvals.filter(item => item.messageId === id).at(-1)!;
    waiting(true);
    try {
      const status = await new Promise<string>(resolve => {
        const check = () => {
          const state = this.store.current.approvals.find(item => item.id === approval.id)?.status;
          if (state === 'pending' || state === 'executing') return;
          clearTimeout(timer);
          unsubscribe();
          signal.removeEventListener('abort', cancel);
          resolve(state ?? 'cancelled');
        };
        const cancel = () => { this.confirm({ approvalId: approval.id, decision: 'cancel' }); check(); };
        const unsubscribe = this.store.subscribeChat(check);
        const timer = setTimeout(() => { this.store.expire(); check(); }, Math.max(0, approval.expiresAt - this.now()));
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        else check();
      });
      return this.chatOutcome(id, status);
    } finally { waiting(false); }
  }

  private chatOutcome(id: string, status: string) {
    const item = this.store.current.messages.find(message => message.id === id);
    const card = item?.effect ?? item?.card;
    return { state: status, receipt: card?.cardType === 'mutation' ? card : undefined };
  }

  private recoverChatWrites(snapshot: Snapshot) {
    if (!this.store.current.chatWrites.some(item => item.state === 'submitted' && !this.chat.signal(item.messageId))) return;
    try {
      this.store.edit(data => {
        for (const item of data.chatWrites) {
          if (item.state !== 'submitted' || this.chat.signal(item.messageId)) continue;
          let observed: ReturnType<typeof readback> | undefined;
          try {
            if (item.prior) observed = readback(prepareWrite(item.prior, item.action, this.bot.capabilities,
              Date.parse(item.prior.capturedAt)), snapshot);
          } catch { /* A changed or missing host capability leaves this operation unconfirmed. */ }
          item.state = observed?.matched ? 'applied' : 'failed';
          item.prior = undefined;
          item.detail = observed?.matched ? '已从 Mac 读回复核' : '重启后未能确认此前写入，请到业务页核对';
          const run = data.chatRuns[item.messageId];
          if (run) run.steps.push({ label: '重启后核对已提交的改配', state: observed?.matched ? 'done' : 'failed', detail: item.detail });
          if (run) run.steps = run.steps.slice(-24);
        }
        return true;
      });
    } catch { this.options.report?.('未能保存重启后的管家读回结果'); }
  }

  private selectReset(snapshot: Snapshot, action: BotWrite, picked?: string) {
    if (action.method !== 'quota.spendReset') return { action };
    const windows = resetChoices(snapshot, this.bot.capabilities.reset, action.params.accountPin, this.now());
    const selected = picked ?? action.params.window ?? (windows.length === 1 ? windows[0]?.id : undefined);
    if (selected && !windows.some(window => window.id === selected)) throw new HostError('BAD_REQUEST', '请选择本机提供的重置窗口');
    if (!selected && windows.length > 1) return { windows };
    return { action: { ...action, params: { ...action.params, window: selected } } };
  }
  private async beginNaturalWrite(id: string, action: BotWrite, origin: Partial<Body>) {
    const snapshot = await this.snapshot();
    if (!this.store.current.messages.some(message => message.id === id)) return;
    const selected = this.selectReset(snapshot, action);
    if ('windows' in selected && selected.windows && action.method === 'quota.spendReset') {
      const result = choiceCard('要为这个账号重置哪个窗口？', selected.windows.map(window => ({
        label: window.label, action: { ...action, params: { ...action.params, window: window.id } },
      })));
      return this.finish(id, { ...origin, status: 'done', text: undefined, card: result.card }, result.bindings);
    }
    if (!selected.action) return;
    const prepared = prepareWrite(snapshot, selected.action, this.bot.capabilities, this.now());
    if (destructive(selected.action)) this.openApproval(id, selected.action, prepared, origin);
    else return this.execute(id, selected.action, origin);
  }

  private async runQuick(params: ActionParams<'bot.runQuickAction'>): Promise<BotReceipt> {
    const snapshot = await this.snapshot();
    const source = this.store.current.messages.find(message => message.id === params.messageId);
    const command = this.store.current.actions.find(entry => entry.messageId === params.messageId)?.bindings.find(binding => binding.id === params.actionId)?.command;
    if (!source || !command) throw new HostError('NOT_FOUND', '此动作已失效，请刷新管家卡片');
    if (this.store.current.runs.some(run => run.messageId === source.id && run.actionId === params.actionId)) {
      return { status: source.status === 'working' ? 'queued' : 'completed', messageId: source.id };
    }
    if (source.status === 'working' || source.effect?.status === 'pending_confirm' ||
      source.card?.cardType === 'mutation' && source.card.status === 'pending_confirm') throw new HostError('CONFLICT', '这张卡有一项正在办理的操作');
    this.busy();
    const claim = { messageId: source.id, actionId: params.actionId };
    if (command.kind === 'speed') {
      if (params.window !== undefined) throw new HostError('BAD_REQUEST', '测速不需要指定重置窗口');
      this.store.edit(data => {
        data.runs.push(claim);
        amendMessage(data, source.id, { status: 'working', text: '正在测速，可继续使用其他页面。' });
        return true;
      });
      this.schedule(source.id, () => this.probe(source.id, command.scope));
      return { status: 'queued', messageId: source.id };
    }
    if (params.window !== undefined && command.action.method !== 'quota.spendReset') throw new HostError('BAD_REQUEST', '这个动作不使用重置窗口');
    const selected = this.selectReset(snapshot, command.action, params.window);
    if (selected.windows) return { status: 'choose_window', messageId: source.id, windows: selected.windows };
    const prepared = prepareWrite(snapshot, selected.action, this.bot.capabilities, this.now());
    if (destructive(selected.action)) {
      this.openApproval(source.id, selected.action, prepared, {}, claim);
      return { status: 'completed', messageId: source.id };
    }
    this.store.edit(data => {
      data.runs.push(claim);
      this.setMutation(data, source.id, { cardType: 'mutation', status: 'working', title: prepared.title, diffs: [] });
      return true;
    });
    this.schedule(source.id, () => this.execute(source.id, selected.action));
    return { status: 'queued', messageId: source.id };
  }

  private setMutation(data: BotData, id: string, card: BotMutation, origin: Partial<Body> = {}) {
    const message = data.messages.find(candidate => candidate.id === id);
    const status = card.status === 'working' ? 'working' : card.status === 'failed' ? 'failed' : 'done';
    if (!message) return;
    const showsOriginal = message.card && message.card.cardType !== 'mutation';
    amendMessage(data, id, { ...origin, ...(showsOriginal ? { effect: card } : { card }), status, text: undefined });
    if (message.card?.cardType === 'alert' && (card.status === 'applied' || card.status === 'confirmed')) {
      amendMessage(data, id, { card: { ...message.card, status: 'handled' } });
    }
  }

  private openApproval(id: string, action: BotWrite, prepared: PreparedWrite, origin: Partial<Body>,
    claim?: BotData['runs'][number]) {
    const approvalId = randomId();
    const expiresAt = this.now() + BOT_APPROVAL_MS;
    this.store.edit(data => {
      if (claim) data.runs.push(claim);
      data.approvals.push({ id: approvalId, messageId: id, action, expiresAt, preview: prepared.preview, status: 'pending' });
      this.setMutation(data, id, { cardType: 'mutation', status: 'pending_confirm', title: prepared.title, approvalId,
        confirmLabel: prepared.confirmLabel, expiresAt: new Date(expiresAt).toISOString(), diffs: planDiffs(prepared) }, origin);
      return true;
    });
  }

  private confirm(params: ActionParams<'bot.confirmAction'>): Promise<BotOutcome> | BotOutcome {
    const found = this.store.current.approvals.find(item => item.id === params.approvalId);
    if (!found) throw new HostError('NOT_FOUND', '此确认已离开当前对话');
    const { id, messageId, action, preview } = found;
    if (found.status === 'executing') return this.confirming.get(id) ?? { status: 'failed', messageId };
    if (found.status !== 'pending') return { status: found.status, messageId };
    if (params.decision === 'cancel') {
      this.store.edit(data => {
        data.approvals.find(item => item.id === id)!.status = 'cancelled';
        const message = data.messages.find(item => item.id === messageId);
        amendMessage(data, messageId, approvalCard(message, 'cancelled'));
        return true;
      });
      return { status: 'cancelled', messageId };
    }
    this.store.edit(data => {
      data.approvals.find(item => item.id === id)!.status = 'executing';
      const message = data.messages.find(item => item.id === messageId);
      amendMessage(data, messageId, approvalCard(message, 'working'));
      return true;
    });
    const signal = this.chat.signal(messageId);
    const work = this.execute(messageId, action, {}, { id, preview, expiresAt: found.expiresAt }, signal && { signal, preview })
      .then((status): BotOutcome => ({ status: status === 'confirmed' || status === 'expired' ? status : 'failed', messageId }))
      .finally(() => { this.confirming.delete(id); });
    this.confirming.set(id, work);
    return work;
  }

  private execute(messageId: string, action: BotWrite, origin: Partial<Body> = {},
    approval?: { id: string; preview: string; expiresAt: number }, task?: { signal: AbortSignal; preview: string }) {
    return this.writes.run(async () => {
      let status: BotMutation['status'] = 'failed';
      let title = '没有完成变更';
      let diffs: BotMutation['diffs'] = [];
      let errorText: string | undefined;
      let journal = -1;
      try {
        task?.signal.throwIfAborted();
        const snapshot = await this.options.sample();
        if (!this.store.current.messages.some(message => message.id === messageId)) return status;
        const before = prepareWrite(snapshot, action, this.bot.capabilities, this.now());
        title = before.title;
        if (destructive(action) && !approval) throw new HostError('FORBIDDEN', '此操作必须在卡片上确认');
        if (approval && this.now() >= approval.expiresAt) status = 'expired';
        else {
          if (approval && approval.preview !== before.preview) throw new HostError('CONFLICT', '办理对象或影响已变化，请重新发起确认');
          if (task && task.preview !== before.preview) throw new HostError('CONFLICT', '办理前数据已变化，请重新核对后再试');
          task?.signal.throwIfAborted();
          if (task) this.store.edit(data => {
            journal = data.chatWrites.length;
            data.chatWrites.push({ messageId, action, preview: before.preview, state: 'submitted', prior: { ...snapshot, recentSessions: [] } });
            return true;
          });
          try {
            const result = await this.options.host.execute(action);
            if (result.ok === false) errorText = result.errorText ?? '宿主未确认执行结果';
          } catch (error) { errorText = safeError(error); }
          const observed = await this.options.sample();
          const actual = readback(before, observed);
          this.observe(observed, true);
          diffs = actual.diffs;
          if (actual.matched && !errorText) status = approval ? 'confirmed' : 'applied';
          else errorText ??= '宿主读回值与预期不同，请在业务页核对';
        }
      } catch (error) { errorText ??= safeError(error); }
      this.store.edit(data => {
        const entry = journal >= 0 ? data.chatWrites.filter(item => item.messageId === messageId && item.state === 'submitted').at(-1) : undefined;
        if (entry) {
          entry.state = status === 'confirmed' || status === 'applied' ? 'applied' : 'failed';
          entry.prior = undefined;
          entry.detail = errorText;
        }
        const record = approval && data.approvals.find(item => item.id === approval.id);
        if (record) record.status = status === 'confirmed' || status === 'expired' ? status : 'failed';
        this.setMutation(data, messageId, { cardType: 'mutation', status, title, diffs, errorText }, origin);
        return true;
      });
      return status;
    });
  }
}
