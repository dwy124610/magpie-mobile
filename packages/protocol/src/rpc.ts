import { z } from 'zod';
import { botConfigPatchSchema, botCursorSchema, botEventSchema, botOutcomeSchema, botPresetSchema, botReceiptSchema, botSelfTestResultSchema, botSlotSchema, botStateSchema, botTargetSchema } from './bot';
import { botAttachmentRequestSchema, botAttachmentResultSchema } from './botAttachment';
import { botChatEventSchema, botChatRequestSchema, botChatResultSchema } from './botChat';
import { count, id, routingRuleSchema, serviceTierSchema, snapshotPatchSchema, snapshotSchema, templateKind, traceItemSchema, transportId } from './state';
import { quotaUsageSchema } from './quota';
import { subscriptionAccessSchema, subscriptionsSchema } from './subscriptions';
import { pushSecretSchema, pushTicketSchema } from './quotaPush';
import { arenaReplySchema, arenaRequestSchema } from './arena';
import { modelTraceReplySchema, modelTraceRequestSchema, modelTraceSummarySchema } from './modelTrace';

const none = z.strictObject({});
const name = z.string().trim().min(1).max(80);
const agent = { agentId: id, slotId: id.optional() };
const alias = z.string().trim().max(80).optional();
const modelsTarget = { providerId: id, accountPin: id.optional() };
const providerModelMode = z.enum(['all', 'picked', 'best', 'free', 'none']);
const selectedModels = z.array(id).max(1000);
const providerModels = z.strictObject({
  revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  mode: providerModelMode, selected: selectedModels,
  options: z.array(z.strictObject({ id, name, enabled: z.boolean() })).max(2000),
});
export type ProviderModels = z.infer<typeof providerModels>;

const botActionSchemas = {
  'bot.getState': none,
  'bot.configure': botConfigPatchSchema,
  'bot.selfTest': z.strictObject({ slot: botSlotSchema, target: botTargetSchema.optional() }),
  'bot.ask': z.strictObject({ text: z.string().trim().min(1).max(1600), preset: botPresetSchema.optional(), messageId: transportId.optional() }),
  'bot.runQuickAction': z.strictObject({ messageId: transportId, actionId: transportId, window: id.optional() }),
  'bot.confirmAction': z.strictObject({ approvalId: transportId, decision: z.enum(['confirm', 'cancel']) }),
  'bot.markRead': z.strictObject({ upToMessageId: transportId }),
  'bot.clear': none,
  'bot.chat': botChatRequestSchema,
  'bot.attachment': botAttachmentRequestSchema,
};

export const actionSchemas = {
  ...botActionSchemas,
  'arena.request': arenaRequestSchema,
  'modelTrace.request': modelTraceRequestSchema,
  'modelTrace.summary': none,
  'modelTrace.pushStatus': none,
  'modelTrace.pushTicket': z.strictObject({ tokenHash: pushSecretSchema }),
  'modelTrace.push': z.strictObject({ capability: pushSecretSchema.optional() }),
  'connection.probe': none,
  'state.getNow': none,
  'subscriptions.status': none,
  'subscriptions.read': none,
  'subscriptions.pushTicket': z.strictObject({ tokenHash: pushSecretSchema }),
  'subscriptions.push': z.strictObject({ capability: pushSecretSchema.optional() }),
  'trace.subscribe': none,
  'trace.unsubscribe': none,
  'agent.setModel': z.strictObject({ ...agent, model: z.string().max(512) }),
  'agent.setEffort': z.strictObject({ ...agent, effort: id }),
  'agent.setServiceTier': z.strictObject({ agentId: id, tier: z.union([z.literal('off'), serviceTierSchema]) }),
  'profile.apply': z.strictObject({ name }),
  'profile.saveCurrent': z.strictObject({ name }),
  'profile.delete': z.strictObject({ name }),
  'seat.unrest': z.strictObject({ restKey: id }),
  'group.create': z.strictObject({ kind: z.union([z.literal('blank'), templateKind]), name: name.optional() }),
  'group.update': z.strictObject({
    groupId: id, name: name.optional(), strategy: id, classifierModel: id.optional(),
    intentSureThreshold: z.number().min(0).max(1).optional(), rules: z.array(routingRuleSchema).max(100),
    members: z.array(z.strictObject({ target: id, pinnedAccountPin: id.optional(), enabled: z.boolean(), weight: z.number().min(0).optional() })).max(100),
  }),
  'group.delete': z.strictObject({ groupId: id }),
  'quota.spendReset': z.strictObject({ accountPin: id, window: id.optional() }),
  'quota.setAutoReset': z.strictObject({ accountPin: id, enabled: z.boolean() }),
  'account.checkin': z.strictObject({ accountPin: id.optional() }),
  'quota.refresh': z.strictObject({ providerId: id.optional() }),
  'quota.usage': z.strictObject({ accountPin: id, windowIndex: count.max(200), windowName: id }),
  'provider.setPoolAndPolicy': z.strictObject({
    providerId: id, poolStrategy: id.optional(), accountWeights: z.record(id, z.number().min(0)).optional(),
    limitRestOff: z.boolean().optional(), restCapOff: z.boolean().optional(),
  }),
  'provider.models.get': z.strictObject(modelsTarget),
  'provider.models.set': z.strictObject({ ...modelsTarget, revision: providerModels.shape.revision, mode: providerModelMode, selected: selectedModels }),
  'account.test': z.strictObject({ accountPin: id, model: id.optional() }),
  'account.update': z.strictObject({ accountPin: id, enabled: z.boolean().optional(), alias }),
  'provider.addApiKey': z.strictObject({ presetId: id, apiKey: z.string().trim().min(1).max(4096), alias }),
  'device.unbindSelf': z.strictObject({ mobileId: transportId }),
};
export type ActionMethod = keyof typeof actionSchemas;
export type ActionParams<M extends ActionMethod> = z.infer<(typeof actionSchemas)[M]>;
export type Action = { [M in ActionMethod]: { method: M; params: ActionParams<M> } }[ActionMethod];
export type BotMethod = keyof typeof botActionSchemas;
export type BotAction = Extract<Action, { method: BotMethod }>;
export function isBotMethod(method: ActionMethod): method is BotMethod {
  return Object.hasOwn(botActionSchemas, method);
}
export function isBotAction(action: Action): action is BotAction {
  return isBotMethod(action.method);
}

export function parseAction(method: string, params: unknown): Action | undefined {
  if (!Object.hasOwn(actionSchemas, method)) return;
  const result = actionSchemas[method as ActionMethod].safeParse(params);
  if (result.success) return { method, params: result.data } as Action;
}

export const errorCodeSchema = z.enum(['BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'UNAVAILABLE', 'HOST_ERROR']);
export type RpcErrorCode = z.infer<typeof errorCodeSchema>;
export const rpcErrorSchema = z.strictObject({ code: errorCodeSchema, message: z.string().max(300) });
const botResultFields = {
  botState: botStateSchema, botReceipt: botReceiptSchema, botSelfTest: botSelfTestResultSchema,
  botOutcome: botOutcomeSchema, botCursor: botCursorSchema,
  botChat: botChatResultSchema,
  botAttachment: botAttachmentResultSchema,
};
const botResultKey = {
  'bot.getState': 'botState', 'bot.configure': 'botState', 'bot.selfTest': 'botSelfTest',
  'bot.ask': 'botReceipt', 'bot.runQuickAction': 'botReceipt', 'bot.confirmAction': 'botOutcome',
  'bot.markRead': 'botCursor', 'bot.clear': 'botCursor',
  'bot.chat': 'botChat',
  'bot.attachment': 'botAttachment',
} as const satisfies Record<BotMethod, keyof typeof botResultFields>;
export const resultSchema = z.strictObject({
  snapshot: snapshotSchema.optional(), ok: z.boolean().optional(),
  latencyMs: z.number().min(0).optional(), errorText: z.string().max(300).optional(),
  quotaUsage: quotaUsageSchema.optional(),
  subscriptions: subscriptionsSchema.optional(),
  subscriptionAccess: subscriptionAccessSchema.optional(),
  quotaPushTicket: z.strictObject({ ticket: pushTicketSchema, mobileId: transportId }).optional(),
  modelTracePush: z.strictObject({ available: z.boolean(), enabled: z.boolean() }).optional(),
  providerModels: providerModels.optional(),
  arena: arenaReplySchema.optional(), modelTrace: modelTraceReplySchema.optional(), modelTraceSummary: modelTraceSummarySchema.optional(),
  ...z.object(botResultFields).partial().shape,
}).refine(result => {
  const fields = Object.keys(result);
  return fields.length <= 1 || fields.every(field => !Object.hasOwn(botResultFields, field));
});
export type RpcResult = z.infer<typeof resultSchema>;
export function botResultMatches(method: BotMethod, result: RpcResult): boolean {
  return result[botResultKey[method]] !== undefined &&
    (method !== 'bot.ask' || result.botReceipt?.status !== 'choose_window');
}
export const stateSyncSchema = z.union([
  z.strictObject({ full: snapshotSchema, revision: count }).refine(({ full, revision }) => full.revision === revision),
  z.strictObject({ patch: snapshotPatchSchema, revision: count }),
]);
export const traceBatchSchema = z.strictObject({ inFlightCount: count, items: z.array(traceItemSchema).max(200) });
export type TraceBatch = z.infer<typeof traceBatchSchema>;
const header = { channel: transportId, seq: count.min(1) };
export const channelHelloSchema = z.strictObject({ kind: z.literal('hello'), nonce: transportId });
export const channelReadySchema = z.strictObject({ kind: z.literal('ready'), nonce: transportId, channel: transportId });
export const rpcCallSchema = z.strictObject({ kind: z.literal('call'), ...header, id: transportId, method: id, params: z.unknown() });
export const rpcReplySchema = z.union([
  z.strictObject({ kind: z.literal('result'), ...header, id: transportId, result: resultSchema }),
  z.strictObject({ kind: z.literal('result'), ...header, id: transportId, error: rpcErrorSchema }),
]);
export const rpcEventSchema = z.discriminatedUnion('method', [
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('state.sync'), params: stateSyncSchema }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('trace.batch'), params: traceBatchSchema }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('device.unbound'), params: none }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('transport.rebindRequired'), params: none }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('subscriptions.access'), params: subscriptionAccessSchema }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('bot.event'), params: botEventSchema }),
  z.strictObject({ kind: z.literal('event'), ...header, method: z.literal('bot.chat.event'), params: botChatEventSchema }),
]);
export type RpcReply = z.infer<typeof rpcReplySchema>;
export type RpcEvent = z.infer<typeof rpcEventSchema>;
export type Event = RpcEvent extends infer E ? E extends RpcEvent ? Pick<E, 'method' | 'params'> : never : never;
