import { chmodSync, lstatSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import {
  BOT_HISTORY_LIMIT, BOT_MESSAGE_BYTES, botConfigSchema, botMessageSchema, botOutcomeSchema, botReadOrder, botSpeedItemSchema,
  count, randomId, timestamp, transportId,
} from '@magpie-mobile/protocol';
import type { BotConfig, BotCursor, BotEvent, BotMessage, BotMutation } from '@magpie-mobile/protocol';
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
const stateSchema = z.strictObject({
  version: z.literal(1), revision: count, lastOrder: count, readThrough: count, config: botConfigSchema,
  messages: z.array(botMessageSchema).max(BOT_HISTORY_LIMIT),
  dedupe: z.array(dedupeSchema).max(BOT_DEDUPE_LIMIT),
  actions: z.array(z.strictObject({ messageId: transportId, bindings: z.array(boundActionSchema).max(30) })).max(BOT_HISTORY_LIMIT),
  runs: z.array(z.strictObject({ messageId: transportId, actionId: transportId })).max(BOT_HISTORY_LIMIT * 30),
  approvals: z.array(approvalSchema).max(BOT_HISTORY_LIMIT),
  speeds: z.array(z.strictObject({ at: timestamp, items: z.array(botSpeedItemSchema).max(40) })).max(10),
});
export type BotData = z.infer<typeof stateSchema>;
export type Approval = z.infer<typeof approvalSchema>;
export type Dedupe = z.infer<typeof dedupeSchema>;
type MessageBody = Omit<BotMessage, 'id' | 'order' | 'createdAt'>;
export type BotChange = BotEvent extends infer Event ? Event extends BotEvent ? Omit<Event, keyof BotCursor> : never : never;

const empty = (): BotData => ({
  version: 1, revision: 0, lastOrder: 0, readThrough: 0, config: structuredClone(defaultBotConfig),
  messages: [], dedupe: [], actions: [], runs: [], approvals: [], speeds: [],
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function addMessage(data: BotData, body: MessageBody, now: number): BotMessage {
  const message = boundedMessage({ ...body, id: randomId(), order: ++data.lastOrder, createdAt: new Date(now).toISOString() });
  data.messages.push(message);
  return message;
}
export function amendMessage(data: BotData, id: string, patch: Partial<MessageBody>): BotMessage | undefined {
  const index = data.messages.findIndex(message => message.id === id);
  const message = data.messages[index];
  if (!message) return;
  return data.messages[index] = boundedMessage({ ...message, ...patch });
}

function boundedMessage(message: BotMessage): BotMessage {
  if (new TextEncoder().encode(JSON.stringify(message)).length <= BOT_MESSAGE_BYTES) return botMessageSchema.parse(message);
  const { card } = message;
  if (card?.cardType === 'insight') {
    const sections = card.sections.map(section => ({ ...section, rows: [...section.rows] }));
    const reduced = { ...message, card: { ...card, sections } };
    while (new TextEncoder().encode(JSON.stringify(reduced)).length > BOT_MESSAGE_BYTES) {
      const section = [...sections].reverse().find(section => section.rows.length > 1);
      if (!section) break;
      section.rows.pop();
    }
    return botMessageSchema.parse(reduced);
  }
  return botMessageSchema.parse(message);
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

  constructor(private readonly path: string, private readonly now: () => number = Date.now) {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) throw new Error('Expected a regular Bot state file');
      if ((stat.mode & 0o777) !== 0o600) chmodSync(path, 0o600);
      this.data = stateSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.data = empty();
    }
    this.edit(data => {
      const errorText = 'Mac 已重启，未确认结果，请先核对当前状态';
      let changed = false;
      for (const approval of data.approvals) {
        if (approval.status === 'executing') { approval.status = 'failed'; changed = true; }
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
  cursor(data: Readonly<BotData> = this.data): BotCursor {
    const unread = data.messages.filter(message => message.role === 'system_alert' && botReadOrder(message) > data.readThrough &&
      message.card?.cardType === 'alert' && message.card.status === 'active');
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

  edit(apply: (data: BotData) => boolean): boolean {
    const previous = this.data;
    const next = structuredClone(previous);
    if (!apply(next)) return false;
    next.revision++;
    next.messages = next.messages.slice(-BOT_HISTORY_LIMIT);
    const ids = new Set(next.messages.map(message => message.id));
    next.actions = next.actions.filter(entry => ids.has(entry.messageId));
    next.runs = next.runs.filter(entry => ids.has(entry.messageId));
    next.approvals = next.approvals.filter(entry => ids.has(entry.messageId)).slice(-BOT_HISTORY_LIMIT);
    next.dedupe.sort((a, b) => b.touchedAt - a.touchedAt);
    next.dedupe = next.dedupe.slice(0, BOT_DEDUPE_LIMIT);
    next.speeds = next.speeds.slice(-10);
    atomicWrite(this.path, JSON.stringify(stateSchema.parse(next)));
    this.data = next;
    if (!this.listeners.size) return true;

    const prior = new Map(previous.messages.map(message => [message.id, message]));
    const removedIds = previous.messages.filter(message => !ids.has(message.id)).map(message => message.id);
    const cursor = this.cursor();
    const changes: BotChange[] = [];
    if (!same(previous.config, next.config)) changes.push({ kind: 'config.updated', config: next.config });
    if (removedIds.length) changes.push({ kind: 'conversation.cleared', removedIds });
    for (const message of next.messages) {
      const old = prior.get(message.id);
      if (!old) changes.push({ kind: 'message.appended', message });
      else if (!same(old, message)) changes.push({ kind: 'message.updated', message });
    }
    if (!changes.length && previous.readThrough !== next.readThrough) changes.push({ kind: 'read.updated' });
    for (const change of changes) for (const listener of this.listeners) listener({ ...cursor, ...change });
    return true;
  }

  markRead(id: string): BotCursor {
    const message = this.data.messages.find(candidate => candidate.id === id);
    if (!message) return this.cursor();
    const through = botReadOrder(message);
    if (through > this.data.readThrough) this.edit(data => { data.readThrough = through; return true; });
    return this.cursor();
  }

  clear(): BotCursor {
    this.edit(data => {
      const length = data.messages.length;
      data.messages = data.messages.filter(message => message.role === 'system_alert').map(message => {
        const { effect, ...rest } = message;
        return effect?.status === 'pending_confirm' ? rest : message;
      });
      const approvals = data.approvals.length;
      data.approvals = data.approvals.filter(entry => entry.status !== 'pending');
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
