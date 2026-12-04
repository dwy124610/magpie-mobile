import { z } from 'zod';
import { botSummarySchema, count, id, timestamp, transportId } from './state';

export const BOT_HISTORY_LIMIT = 50;
export const BOT_MESSAGE_BYTES = 18_000;
export const BOT_CATALOG_BYTES = 400_000;
const text = z.string().max(512);
const title = z.string().min(1).max(160);
const percent = z.number().min(0).max(100);
const duration = z.number().min(0);
const part = /^(?!auto$|same$|\.$|\.\.$)[a-z0-9][a-z0-9._:@+~-]*$/i;

export const botModelIdSchema = z.string().max(256).refine(value => {
  const [provider = '', ...model] = value.split('/');
  return /^[a-z0-9][a-z0-9._-]{0,127}$/.test(provider) && !['group', 'auto', 'same'].includes(provider) &&
    model.length > 0 && model.every(segment => part.test(segment));
});
export const botTargetSchema = z.strictObject({ model: botModelIdSchema, accountPin: id.optional() });
export const botSlotSchema = z.enum(['primary', 'fallback']);
const models = {
  primaryModel: botModelIdSchema.optional(), primaryAccountPin: id.optional(),
  fallbackModel: botModelIdSchema.optional(), fallbackAccountPin: id.optional(),
};
export const botRulesSchema = z.strictObject({
  cooldownAlert: z.boolean(), quotaLowAlert: z.boolean(), quotaLowThreshold: percent,
  resetWasteAlert: z.boolean(), resetLeadMinutes: z.number().int().min(1).max(1440), resetUnderusedMax: percent,
  expiryAlert: z.boolean(), resetCardLeadHours: z.number().int().min(1).max(168),
  checkinAlert: z.boolean(), checkinRemindHour: z.number().int().min(0).max(23),
});
export const botConfigSchema = z.strictObject({ enabled: z.boolean(), macSystemNotify: z.boolean(), ...models, rules: botRulesSchema })
  .refine(config => (!config.primaryAccountPin || config.primaryModel) && (!config.fallbackAccountPin || config.fallbackModel));
export const botConfigPatchSchema = z.strictObject({
  enabled: z.boolean().optional(), macSystemNotify: z.boolean().optional(),
  primaryModel: botModelIdSchema.nullish(), primaryAccountPin: id.nullish(),
  fallbackModel: botModelIdSchema.nullish(), fallbackAccountPin: id.nullish(),
  rules: botRulesSchema.partial().optional(),
});
export const botPresetSchema = z.enum(['health', 'quotas', 'speed', 'config']);
export const botAccountRefSchema = z.strictObject({
  providerId: id, accountPin: id, displayLabel: title, model: botModelIdSchema.optional(), window: id.optional(),
});
export const botQuickActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ id: transportId, kind: z.literal('rpc'), label: title, tone: z.enum(['primary', 'warning', 'danger']).optional() }),
  z.strictObject({ id: transportId, kind: z.literal('prompt'), label: title, query: z.string().min(1).max(300) }),
  z.strictObject({ id: transportId, kind: z.literal('navigate'), label: title, to: z.literal('quotas'), accountPin: id }),
]);
export const botWindowSchema = z.strictObject({ id, label: title });
const actions = z.array(botQuickActionSchema).max(10);
const metric = z.strictObject({ label: title, value: text });
const row = metric.extend({ subtext: text.optional(), percent: percent.optional(), tone: z.enum(['success', 'warning', 'danger']).optional() });
export const botSpeedItemSchema = z.intersection(
  z.object({ accountPin: id, displayLabel: title, model: botModelIdSchema }),
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), latencyMs: duration, fastest: z.boolean().optional() }),
    z.object({ ok: z.literal(false), errorText: z.string().max(300) }),
  ]),
);
const confirmationStatus = z.enum(['confirmed', 'cancelled', 'expired', 'failed']);
export const botMutationSchema = z.strictObject({
  cardType: z.literal('mutation'), status: z.enum(['working', 'applied', 'pending_confirm', ...confirmationStatus.options]), title,
  approvalId: transportId.optional(), expiresAt: timestamp.optional(), confirmLabel: title.optional(),
  diffs: z.array(z.strictObject({ label: title, before: text, after: text })).max(20),
  errorText: z.string().max(300).optional(), actions: actions.optional(),
}).refine(card => card.status !== 'pending_confirm' || (card.approvalId && card.expiresAt && card.confirmLabel));
export const botCardSchema = z.discriminatedUnion('cardType', [
  z.strictObject({
    cardType: z.literal('alert'), category: z.enum(['cooldown', 'quota_low', 'reset_waste', 'account_expired', 'reset_card_expiring', 'checkin_missed']),
    severity: z.enum(['warning', 'danger', 'info']), title, summary: text, status: z.enum(['active', 'handled', 'recovered']),
    until: timestamp.optional(), metrics: z.array(metric).max(10).optional(), actions,
  }),
  z.strictObject({
    cardType: z.literal('insight'), topic: z.enum(['config', 'quota', 'usage', 'trace_diagnosis']), title,
    sections: z.array(z.strictObject({ heading: title, rows: z.array(row).max(30) })).max(12), actions: actions.optional(),
  }),
  z.strictObject({
    cardType: z.literal('speed_rank'), title, testedAt: timestamp.optional(),
    items: z.array(botSpeedItemSchema).max(40), actions,
  }),
  z.strictObject({
    cardType: z.literal('advice'), title, scoreSummary: text,
    items: z.array(z.strictObject({
      id: transportId, category: z.enum(['stop_loss', 'save_quota', 'speed_up']), problem: text, suggestion: text, benefit: text,
      applyAction: botQuickActionSchema.optional(),
    })).max(12), actions: actions.optional(),
  }),
  botMutationSchema,
]);
const wireBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const BOT_TEXT_LIMIT = 4000;
export const BOT_THINKING_LIMIT = 6000;
export const botMessageSchema = z.strictObject({
  id: transportId, order: count.min(1), createdAt: timestamp, role: z.enum(['user', 'assistant', 'system_alert']),
  status: z.enum(['working', 'done', 'failed']), text: z.string().max(BOT_TEXT_LIMIT).optional(), card: botCardSchema.optional(),
  attentionOrder: count.optional(), effect: botMutationSchema.optional(), context: botAccountRefSchema.optional(),
  servedModel: botModelIdSchema.optional(), fallbackUsed: z.boolean().optional(),
}).refine(message => !!(message.text || message.card) && wireBytes(message) <= BOT_MESSAGE_BYTES);
export const botReadOrder = (message: Pick<z.infer<typeof botMessageSchema>, 'order' | 'attentionOrder'>): number =>
  Math.max(message.order, message.attentionOrder ?? 0);

export const botFollowUpText = (message: Pick<BotMessage, 'context'>) =>
  message.context ? '它几点重置？' : '接下来先检查什么？';

export function boundBotMessage(message: BotMessage): BotMessage {
  let next = message.text && message.text.length > BOT_TEXT_LIMIT
    ? { ...message, text: message.text.slice(0, BOT_TEXT_LIMIT) } : message;
  let excess = wireBytes(next) - BOT_MESSAGE_BYTES;
  if (excess <= 0) return botMessageSchema.parse(next);
  if (next.card?.cardType === 'insight') {
    const sections = next.card.sections.map(section => ({ ...section, rows: [...section.rows] }));
    for (const section of [...sections].reverse()) {
      while (excess > 0 && section.rows.length > 1) excess -= wireBytes(section.rows.pop()) + 1;
    }
    while (excess > 0 && sections.length > 1) excess -= wireBytes(sections.pop()) + 1;
    next = { ...next, card: { ...next.card, sections } };
    excess = wireBytes(next) - BOT_MESSAGE_BYTES;
  }
  if (excess > 0 && next.text) {
    let trimmed = next.text;
    while (trimmed.length > 64 && excess > 0) {
      trimmed = trimmed.slice(0, Math.max(64, trimmed.length - Math.max(16, Math.ceil(excess / 2))));
      next = { ...next, text: trimmed };
      excess = wireBytes(next) - BOT_MESSAGE_BYTES;
    }
  }
  return botMessageSchema.parse(next);
}

export const botModelSchema = z.strictObject({
  id: botModelIdSchema, providerName: title,
  accounts: z.array(z.strictObject({ accountPin: id, displayLabel: title })).min(1),
});
const catalogSchema = z.array(botModelSchema).refine(value => wireBytes(value) <= BOT_CATALOG_BYTES);
export const botCursorSchema = z.strictObject({ revision: count, readThrough: count, summary: botSummarySchema });
export const botStateSchema = botCursorSchema.extend({
  config: botConfigSchema, models: catalogSchema, messages: z.array(botMessageSchema).max(BOT_HISTORY_LIMIT),
});
const eventCursor = botCursorSchema.shape;
export const botEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...eventCursor, kind: z.literal('message.appended'), message: botMessageSchema }),
  z.strictObject({ ...eventCursor, kind: z.literal('message.updated'), message: botMessageSchema }),
  z.strictObject({ ...eventCursor, kind: z.literal('config.updated'), config: botConfigSchema }),
  z.strictObject({ ...eventCursor, kind: z.literal('read.updated') }),
  z.strictObject({ ...eventCursor, kind: z.literal('conversation.cleared'), removedIds: z.array(transportId).max(BOT_HISTORY_LIMIT) }),
]);
export const botReceiptSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['queued', 'completed']), messageId: transportId }),
  z.strictObject({ status: z.literal('choose_window'), messageId: transportId, windows: z.array(botWindowSchema).min(2).max(20) }),
]);
export const botOutcomeSchema = z.strictObject({ status: confirmationStatus, messageId: transportId });
export const botSelfTestResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), target: botTargetSchema, latencyMs: duration }),
  z.strictObject({ ok: z.literal(false), target: botTargetSchema, latencyMs: duration, errorText: z.string().max(300) }),
]);

export type BotAccountRef = z.infer<typeof botAccountRefSchema>;
export type BotTarget = z.infer<typeof botTargetSchema>;
export type BotSlot = z.infer<typeof botSlotSchema>;
export type BotConfig = z.infer<typeof botConfigSchema>;
export type BotConfigPatch = z.infer<typeof botConfigPatchSchema>;
export type BotPreset = z.infer<typeof botPresetSchema>;
export type BotQuickAction = z.infer<typeof botQuickActionSchema>;
export type BotWindow = z.infer<typeof botWindowSchema>;
export type BotCard = z.infer<typeof botCardSchema>;
export type BotMutation = z.infer<typeof botMutationSchema>;
export type BotMessage = z.infer<typeof botMessageSchema>;
export type BotSummary = z.infer<typeof botSummarySchema>;
export type BotModel = z.infer<typeof botModelSchema>;
export type BotState = z.infer<typeof botStateSchema>;
export type BotCursor = z.infer<typeof botCursorSchema>;
export type BotEvent = z.infer<typeof botEventSchema>;
export type BotReceipt = z.infer<typeof botReceiptSchema>;
export type BotOutcome = z.infer<typeof botOutcomeSchema>;
export type BotSelfTestResult = z.infer<typeof botSelfTestResultSchema>;
export type BotSpeedItem = z.infer<typeof botSpeedItemSchema>;
