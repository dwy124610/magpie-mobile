import { z } from 'zod';

export const id = z.string().min(1).max(512);
export const transportId = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/);
export const bytes32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const timestamp = z.iso.datetime({ offset: true });
export const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const value = z.number().min(0);
const label = z.string().max(512);
const labels = z.array(label);
const pct = z.number().min(0).max(100);

export const serviceTierSchema = z.enum(['priority', 'ultrafast']);
export const agentModelSlotSchema = z.object({
  slotId: id, label, currentModel: label, effort: label.optional(), supportedEfforts: labels,
  allowSameAsMain: z.boolean(),
});
export const agentSchema = z.object({
  id, name: label, installed: z.boolean(), connected: z.boolean(), currentModel: label,
  effort: label.optional(), supportedEfforts: labels, serviceTier: z.union([z.literal('off'), serviceTierSchema]),
  supportedServiceTiers: z.array(serviceTierSchema), extraSlots: z.array(agentModelSlotSchema),
  availableModels: labels, requiresRestart: z.boolean(),
});
export const routingRuleSchema = z.object({
  id, enabled: z.boolean(), intent: label.optional(), minContextTokens: count.optional(),
  hasImage: z.boolean().optional(), reasoning: label.optional(), agentId: id.optional(), targetModel: id,
});
export const routingMemberSchema = z.object({
  target: id, pinnedAccountPin: id.optional(), pinnedAccountLabel: label.optional(),
  enabled: z.boolean(), weight: value.optional(),
});
export const routingGroupSchema = z.object({
  id, name: label, strategy: id, availableStrategies: labels, classifierModel: id.optional(),
  intentSureThreshold: z.number().min(0).max(1).optional(),
  rules: z.array(routingRuleSchema), members: z.array(routingMemberSchema),
});
export const templateKind = z.enum(['smart', 'thrifty', 'steady']);
// Keep the numeric subtotal for v1 readers. Only true certifies a complete
// amount; false and older snapshots without this field aren't priced totals.
const costFields = { costUsd: value, costComplete: z.boolean().optional() };
export const usageBucketSchema = z.object({
  calls: count, errors: count, inputTokens: count, outputTokens: count, cacheReadTokens: count, ...costFields,
  byModel: z.array(z.object({ model: label, calls: count, tokens: count, ...costFields })),
  byAgent: z.array(z.object({ agent: label, name: label, calls: count, tokens: count, ...costFields })),
});
export const usageDaySchema = usageBucketSchema.extend({ date: z.iso.date() });
const usagePeriodSchema = usageBucketSchema.extend({ dailyBars: z.array(usageDaySchema) });
export const quotaWindowSchema = z.object({
  name: label, usedPercent: pct.optional(), displayText: label.optional(), resetsAt: timestamp.optional(), aside: z.boolean().optional(),
  lane: label.optional(), pool: label.optional(),
  capacity: z.object({ unit: id, limit: value.positive(), remaining: value }).refine(amount => amount.remaining <= amount.limit).optional(),
});
export type QuotaWindow = z.infer<typeof quotaWindowSchema>;
export const quotaSchema = z.object({
  providerId: id, providerName: label, accountPin: id, kind: z.enum(['account', 'key']),
  displayLabel: label, accountHint: label.optional(), enabled: z.boolean(), weight: value.optional(), signInStatus: z.enum(['ok', 'expired']),
  planName: label.optional(), modelFamily: label.optional(),
  checkin: z.object({ enabled: z.boolean(), checkedInToday: z.boolean(), streakDays: count.optional(), lastMessage: label.optional() }).optional(),
  resets: z.object({
    count, byWindow: z.boolean(), fiveHour: count.optional(), weekly: count.optional(), team: count.optional(),
    nearestExpiresAt: timestamp.optional(), autoSpendExpiring: z.boolean(),
    cards: z.array(z.object({ id: id.optional(), window: label.optional(), expiresAt: timestamp.optional() })).optional(),
  }).optional(),
  windows: z.array(quotaWindowSchema),
});
export const botSummarySchema = z.strictObject({
  enabled: z.boolean(), unread: count.max(50),
  latestUnreadAlert: z.strictObject({ messageId: transportId, order: count, title: z.string().max(160), severity: z.enum(['warning', 'danger']) }).optional(),
});
export const transportKindSchema = z.enum(['lan', 'vps', 'official']);
// Keep the numeric wire format readable by older mobile clients.
export const UNLIMITED_RELAY_QUOTA = Number.MAX_SAFE_INTEGER;
export const transportQuotaSchema = z.object({ usedBytes: count, quotaBytes: count.positive() });
export const transportSchema = z.object({
  kind: transportKindSchema,
  host: z.string().max(256),
  quota: transportQuotaSchema.optional(),
});
export type TransportKind = z.infer<typeof transportKindSchema>;
export type TransportQuota = z.infer<typeof transportQuotaSchema>;
export type TransportInfo = z.infer<typeof transportSchema>;

export const inspectionFailureSchema = z.object({
  id, model: label, statusCode: count.min(500).max(599), at: timestamp, accountPin: id.optional(),
  stage: z.enum(['queued', 'checking', 'clear', 'inconclusive', 'pending_off', 'off', 'restored', 'released']).optional(),
  detail: z.string().max(550).optional(), updatedAt: timestamp.optional(),
});
export type InspectionFailure = z.infer<typeof inspectionFailureSchema>;

export const snapshotSchema = z.object({
  schemaVersion: z.literal(1), revision: count, capturedAt: timestamp,
  allowedProvider: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/).optional(),
  usageOnly: z.literal(true).optional(),
  subscriptionsSupported: z.literal(true).optional(),
  canUpdateAccounts: z.boolean().optional(),
  providerModelEditing: z.literal(true).optional(),
  quotaHistorySupported: z.boolean().optional(),
  botSummary: botSummarySchema.optional(),
  transport: transportSchema.optional(),
  macInfo: z.object({ macId: transportId, hostname: label, magpieVersion: label, gatewayPort: z.number().int().min(1).max(65535) }),
  agents: z.array(agentSchema), profiles: z.array(z.object({ name: label, active: z.boolean() })),
  recentSessions: z.array(z.object({
    sessionId: id, agentId: id, agentName: label, projectFolder: label, title: label, model: label,
    activeState: z.enum(['running', 'idle']), updatedAt: timestamp, totalTokens: count, ...costFields,
  })).max(20),
  seatHealth: z.array(z.object({
    restKey: id, accountPin: id, providerId: id, providerName: label, displayLabel: label, accountHint: label.optional(), modelId: id.optional(),
    state: z.enum(['resting', 'busy']), reason: label.optional(), restUntil: timestamp.optional(),
    busyRequests: count.optional(), highConcurrency: z.boolean().optional(), loadPercent: pct.optional(), canUnrest: z.boolean(), cooldownAlertable: z.boolean().optional(),
  })),
  inspectionFailures: z.array(inspectionFailureSchema).optional(),
  quotas: z.array(quotaSchema),
  providers: z.array(z.object({
    providerId: id, providerName: label, accountCount: count, poolStrategy: label, availablePoolStrategies: labels,
    limitRestOff: z.boolean(), restCapOff: z.boolean(),
  })),
  usage: z.object({ today: usageBucketSchema, '7d': usagePeriodSchema, '30d': usagePeriodSchema }),
  routingGroups: z.array(routingGroupSchema),
  groupTemplates: z.array(z.object({ kind: templateKind, title: label, summary: label, ready: z.boolean(), missingHint: label.optional() })),
  providerPresets: z.array(z.object({ id, name: label, authKind: z.enum(['api_key', 'browser_oauth_mac_only']) })),
});
export const snapshotPatchSchema = snapshotSchema.omit({ schemaVersion: true, revision: true, macInfo: true }).partial();

export function isAlertableCooldown(seat: z.infer<typeof snapshotSchema>['seatHealth'][number]): boolean {
  return seat.state === 'resting' && seat.cooldownAlertable !== false;
}

export const traceItemSchema = z.object({
  routeId: id, startedAt: timestamp, status: z.enum(['in_flight', 'ok', 'error']), httpStatus: count.optional(),
  agentId: id, agentName: label, folder: label.optional(), requestedModel: label,
  servedProvider: label.optional(), servedModel: label.optional(), servedAccountLabel: label.optional(),
  serviceTier: serviceTierSchema.optional(), intentMatched: label.optional(),
  attempts: z.array(z.object({ provider: label, accountLabel: label.optional(), model: label,
    status: z.union([count, z.literal('in_flight')]), reason: label.optional(), ms: value.optional() })),
  contextWindow: z.object({ usedTokens: count, limitTokens: count, systemTokens: count, toolsTokens: count,
    cachedTokens: count, historyTokens: count }).optional(),
  ttftMs: value.optional(), durationMs: value.optional(), inputTokens: count.optional(), outputTokens: count.optional(),
  cacheReadTokens: count.optional(), costUsd: value.optional(), maskedCount: count.optional(),
});
export type AgentModelSlot = z.infer<typeof agentModelSlotSchema>;
export type RoutingRuleItem = z.infer<typeof routingRuleSchema>;
export type UsageAggregateBucket = z.infer<typeof usageBucketSchema>;
export type UsageDay = z.infer<typeof usageDaySchema>;
export type MagpieStateSnapshot = z.infer<typeof snapshotSchema>;
export type LiveRouteTraceItem = z.infer<typeof traceItemSchema>;
export type ServiceTier = z.infer<typeof serviceTierSchema>;
