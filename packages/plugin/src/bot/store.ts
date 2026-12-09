import { chmodSync, lstatSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  BOT_HISTORY_LIMIT, botConfigSchema, botMessageSchema, botOutcomeSchema, botReadOrder, botSpeedItemSchema, boundBotMessage,
  botChatRunSchema, botChatSummarySchema, botPresetSchema, count, ORIGINAL_BOT_CHAT, randomId, snapshotSchema, timestamp, transportId,
} from '@magpie-mobile/protocol';
import type { BotChatEvent, BotConfig, BotCursor, BotEvent, BotMessage, BotMutation } from '@magpie-mobile/protocol';
import { atomicWrite } from '../atomic';
import { boundActionSchema, botWriteSchema } from './types';

export const BOT_APPROVAL_MS = 5 * 60_000;
export const BOT_DEDUPE_LIMIT = 200;
export const defaultBotConfig: BotConfig = {
  enabled: false, macSystemNotify: false,
  rules: {
    cooldownAlert: true, quotaLowAlert: true, quotaLowThreshold: 90, resetWasteAlert: true, resetLeadMinutes: 30,
    resetUnderusedMax: 70, expiryAlert: true, resetCardLeadHours: 24, checkinAlert: true, checkinRemindHour: 13,
  },
};
const outcome = botOutcomeSchema.shape.status;
const dedupeSchema = z.strictObject({
  key: z.string().max(2100), category: z.enum(['cooldown', 'quota_low', 'reset_waste', 'account_expired', 'reset_card_expiring', 'checkin_missed']),
  accountPin: z.string().max(512).optional(), window: z.string().max(512).optional(), cycle: z.string().max(80).optional(),
  level: count, active: z.boolean(), messageId: transportId, touchedAt: count,
});
const approvalSchema = z.strictObject({
  id: transportId, messageId: transportId, action: botWriteSchema, expiresAt: count, preview: z.string().max(16_000),
  status: z.enum(['pending', 'executing', ...outcome.options]),
});
const legacySchema = z.strictObject({
  version: z.literal(1), revision: count, lastOrder: count, readThrough: count, config: botConfigSchema,
  messages: z.array(botMessageSchema).max(BOT_HISTORY_LIMIT),
  dedupe: z.array(dedupeSchema).max(BOT_DEDUPE_LIMIT),
  actions: z.array(z.strictObject({ messageId: transportId, bindings: z.array(boundActionSchema).max(30) })).max(BOT_HISTORY_LIMIT),
  runs: z.array(z.strictObject({ messageId: transportId, actionId: transportId })).max(BOT_HISTORY_LIMIT * 30),
  approvals: z.array(approvalSchema).max(BOT_HISTORY_LIMIT),
  speeds: z.array(z.strictObject({ at: timestamp, items: z.array(botSpeedItemSchema).max(40) })).max(10),
});
const turnSchema = z.strictObject({
  chatId: transportId, userId: transportId, replies: z.array(transportId).min(1), selected: transportId,
  preset: botPresetSchema.optional(), sourceId: transportId.optional(),
});
const stateSchema = legacySchema.extend({
  version: z.literal(2), messages: z.array(botMessageSchema), modelTraceReportCursor: count.optional(),
  actions: z.array(legacySchema.shape.actions.element), runs: z.array(legacySchema.shape.runs.element),
  approvals: z.array(approvalSchema), chats: z.array(botChatSummarySchema), turns: z.array(turnSchema),
  chatRuns: z.record(transportId, botChatRunSchema),
  chatWrites: z.array(z.strictObject({ messageId: transportId, action: botWriteSchema, preview: z.string().max(16_000),
    state: z.enum(['submitted', 'applied', 'failed']), detail: z.string().max(300).optional(), prior: snapshotSchema.optional() })),
});
export type BotData = z.infer<typeof stateSchema>;
export type Approval = z.infer<typeof approvalSchema>;
export type Dedupe = z.infer<typeof dedupeSchema>;
type MessageBody = Omit<BotMessage, 'id' | 'order' | 'createdAt'>;
export type BotChange = BotEvent extends infer Event ? Event extends BotEvent ? Omit<Event, keyof BotCursor> : never : never;

const empty = (): BotData => ({
  version: 2, revision: 0, lastOrder: 0, readThrough: 0, config: structuredClone(defaultBotConfig),
  messages: [], dedupe: [], actions: [], runs: [], approvals: [], speeds: [], chats: [], turns: [], chatRuns: {}, chatWrites: [],
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function chatMessages(data: Readonly<BotData>) {
  const index = new Map<string, string>();
  for (const turn of data.turns) {
    index.set(turn.userId, turn.chatId);
    for (const id of turn.replies) index.set(id, turn.chatId);
  }
  return index;
}

export function addMessage(data: BotData, body: MessageBody, now: number, id = randomId()): BotMessage {
  const message = boundBotMessage({ ...body, id, order: ++data.lastOrder, createdAt: new Date(now).toISOString() });
  data.messages.push(message);
  return message;
}
export function amendMessage(data: BotData, id: string, patch: Partial<MessageBody>): BotMessage | undefined {
  const index = data.messages.findIndex(message => message.id === id);
  const message = data.messages[index];
  if (!message) return;
  return data.messages[index] = boundBotMessage({ ...message, ...patch });
}

export function approvalCard(message: BotMessage | undefined, status: 'working' | 'failed' | 'cancelled' | 'expired', errorText?: string): Partial<MessageBody> {
  const old = message?.effect ?? (message?.card?.cardType === 'mutation' ? message.card : undefined);
  if (!old) return {};
  const card: BotMutation = { ...old, status, diffs: status === 'working' ? old.diffs : [], errorText };
  return { [message?.effect ? 'effect' : 'card']: card, status: status === 'failed' ? 'failed' : status === 'working' ? 'working' : 'done' };
}

export class BotStore {
  private data: BotData;
  private readonly listeners = new Set<(event: BotEvent) => void>();
  private readonly chatListeners = new Set<(event: BotChatEvent) => void>();

  constructor(private readonly path: string, private readonly now: () => number = Date.now) {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) throw new Error('Expected a regular Bot state file');
      if ((stat.mode & 0o777) !== 0o600) chmodSync(path, 0o600);
      const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
      const current = stateSchema.safeParse(raw);
      this.data = current.success ? current.data : { ...legacySchema.parse(raw), version: 2, chats: [], turns: [], chatRuns: {}, chatWrites: [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.data = empty();
    }
    this.edit(data => {
      const errorText = 'Mac 已重启，未确认结果，请先核对当前状态';
      let changed = false;
      for (const run of Object.values(data.chatRuns)) {
        if (run.state !== 'running' && run.state !== 'waiting') continue;
        run.state = 'failed';
        run.steps = run.steps.map(step => ['planned', 'running', 'waiting'].includes(step.state) ? { ...step, state: 'stopped' } : step);
        changed = true;
      }
      for (const approval of data.approvals) {
        if (approval.status === 'executing') { approval.status = 'failed'; changed = true; }
        if (approval.status === 'pending' && data.chatRuns[approval.messageId]?.state === 'failed') {
          approval.status = 'cancelled';
          amendMessage(data, approval.messageId, approvalCard(data.messages.find(message => message.id === approval.messageId), 'cancelled'));
          changed = true;
        }
      }
      for (const message of data.messages) {
        const card = message.effect ?? message.card;
        if (card?.cardType === 'mutation' && card.diffs.length && (card.status === 'cancelled' || card.status === 'expired' ||
          (card.status === 'failed' && card.approvalId))) {
          amendMessage(data, message.id, approvalCard(message, card.status, card.errorText));
          changed = true;
          continue;
        }
        if (message.status !== 'working') continue;
        amendMessage(data, message.id, { ...approvalCard(message, 'failed', errorText), status: 'failed', text: errorText });
        changed = true;
      }
      return changed;
    });
    this.expire();
  }

  get current(): Readonly<BotData> { return this.data; }
  legacyMessages(data = this.data): BotMessage[] {
    const chat = chatMessages(data);
    return data.messages.filter(message => !chat.has(message.id));
  }
  cursor(data: Readonly<BotData> = this.data): BotCursor {
    const unread = data.messages.filter(message => message.role === 'system_alert' && botReadOrder(message) > data.readThrough &&
      message.card?.cardType === 'alert' && message.card.status === 'active' && message.card.severity !== 'info');
    const top = unread.filter(message => message.card?.cardType === 'alert' && message.card.severity !== 'info')
      .sort((a, b) => botReadOrder(b) - botReadOrder(a))[0];
    const latestUnreadAlert = data.config.enabled && top?.card?.cardType === 'alert' && top.card.severity !== 'info'
      ? { messageId: top.id, order: botReadOrder(top), title: top.card.title, severity: top.card.severity } : undefined;
    return { revision: data.revision, readThrough: data.readThrough,
      summary: { enabled: data.config.enabled, unread: unread.length, latestUnreadAlert } };
  }

  subscribe(listener: (event: BotEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  subscribeChat(listener: (event: BotChatEvent) => void): () => void {
    this.chatListeners.add(listener);
    return () => { this.chatListeners.delete(listener); };
  }

  edit(apply: (data: BotData) => boolean): boolean {
    const previous = this.data;
    const next = structuredClone(previous);
    if (!apply(next)) return false;
    next.revision++;
    const nextChat = chatMessages(next);
    const legacy = new Set(this.legacyMessages(next).slice(-BOT_HISTORY_LIMIT).map(message => message.id));
    next.messages = next.messages.filter(message => legacy.has(message.id) || nextChat.has(message.id));
    const ids = new Set(next.messages.map(message => message.id));
    next.actions = next.actions.filter(entry => ids.has(entry.messageId));
    next.runs = next.runs.filter(entry => ids.has(entry.messageId));
    next.approvals = next.approvals.filter(entry => ids.has(entry.messageId));
    next.chatWrites = next.chatWrites.filter(entry => ids.has(entry.messageId));
    for (const id of Object.keys(next.chatRuns)) if (!ids.has(id)) delete next.chatRuns[id];
    next.dedupe.sort((a, b) => b.touchedAt - a.touchedAt);
    next.dedupe = next.dedupe.slice(0, BOT_DEDUPE_LIMIT);
    next.speeds = next.speeds.slice(-10);
    atomicWrite(this.path, JSON.stringify(stateSchema.parse(next)));
    this.data = next;
    const oldLegacy = this.legacyMessages(previous);
    const prior = new Map(oldLegacy.map(message => [message.id, message]));
    const removedIds = oldLegacy.filter(message => !legacy.has(message.id)).map(message => message.id);
    const cursor = this.cursor();
    const changes: BotChange[] = [];
    if (!same(previous.config, next.config)) changes.push({ kind: 'config.updated', config: next.config });
    if (removedIds.length) changes.push({ kind: 'conversation.cleared', removedIds });
    for (const message of this.legacyMessages(next)) {
      const old = prior.get(message.id);
      if (!old) changes.push({ kind: 'message.appended', message });
      else if (!same(old, message)) changes.push({ kind: 'message.updated', message });
    }
    if (!changes.length && previous.readThrough !== next.readThrough) changes.push({ kind: 'read.updated' });
    for (const change of changes) for (const listener of this.listeners) listener({ ...cursor, ...change });

    if (this.chatListeners.size) {
      const touched = new Set<string>();
      const oldChat = chatMessages(previous);
      const oldMessages = new Map(previous.messages.map(message => [message.id, message]));
      const oldTurns = new Map(previous.turns.map(turn => [turn.userId, turn]));
      const oldSummaries = new Map(previous.chats.map(chat => [chat.id, chat]));
      for (const message of next.messages) {
        if (message.role === 'system_alert') continue;
        if (!same(message, oldMessages.get(message.id)) || !same(next.chatRuns[message.id], previous.chatRuns[message.id])) {
          touched.add(nextChat.get(message.id) ?? ORIGINAL_BOT_CHAT);
        }
      }
      for (const message of previous.messages) {
        if (message.role !== 'system_alert' && !ids.has(message.id)) touched.add(oldChat.get(message.id) ?? ORIGINAL_BOT_CHAT);
      }
      for (const turn of next.turns) if (!same(turn, oldTurns.get(turn.userId))) touched.add(turn.chatId);
      for (const chat of next.chats) if (!same(chat, oldSummaries.get(chat.id))) touched.add(chat.id);
      for (const chatId of touched) for (const listener of this.chatListeners) listener({ kind: 'changed', chatId, revision: next.revision });
    }
    return true;
  }

  markRead(id: string): BotCursor {
    const message = this.legacyMessages().find(candidate => candidate.id === id);
    if (!message) return this.cursor();
    const through = botReadOrder(message);
    if (through > this.data.readThrough) this.edit(data => { data.readThrough = through; return true; });
    return this.cursor();
  }

  clear(): BotCursor {
    this.edit(data => {
      const length = data.messages.length;
      const chat = chatMessages(data);
      data.messages = data.messages.filter(message => chat.has(message.id) || message.role === 'system_alert').map(message => {
        if (chat.has(message.id)) return message;
        const { effect, ...rest } = message;
        return effect?.status === 'pending_confirm' ? rest : message;
      });
      const approvals = data.approvals.length;
      data.approvals = data.approvals.filter(entry => chat.has(entry.messageId) || entry.status !== 'pending');
      return length !== data.messages.length || approvals !== data.approvals.length;
    });
    return this.cursor();
  }

  expire(): void {
    const now = this.now();
    if (!this.data.approvals.some(item => item.status === 'pending' && item.expiresAt <= now)) return;
    this.edit(data => {
      for (const item of data.approvals) {
        if (item.status !== 'pending' || item.expiresAt > now) continue;
        item.status = 'expired';
        const message = data.messages.find(candidate => candidate.id === item.messageId);
        amendMessage(data, item.messageId, approvalCard(message, 'expired'));
      }
      return true;
    });
  }
}
