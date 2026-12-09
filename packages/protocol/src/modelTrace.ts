import { z } from 'zod';
import { count } from './state';

const provider = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/);
const accountId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const runId = z.uuid();
const model = z.string().max(230);
const rowId = count.min(1);
export const modelTraceStatusSchema = z.enum(['pending', 'match', 'mismatch', 'review', 'failed', 'unsupported', 'cancelled', 'interrupted']);
const runStatus = z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']);
const scope = { provider: provider.optional(), model: model.optional(), accountId: accountId.optional() };
const accountSelection = z.array(accountId).max(500).nullish();
export const modelTraceRequestSchema = z.union([
  z.strictObject({ op: z.literal('start'), mode: z.literal('disabled') }),
  z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('state') }),
    z.strictObject({ op: z.literal('preview'), ...scope, includeAccounts: z.boolean().optional(), accountIds: accountSelection }),
    z.strictObject({ op: z.literal('start'), ...scope, accountIds: accountSelection }),
    z.strictObject({ op: z.literal('details'), runId, after: count.optional(), status: modelTraceStatusSchema.optional() }),
    z.strictObject({ op: z.literal('cancel'), runId }),
    z.strictObject({ op: z.literal('schedule'), enabled: z.boolean() }),
    z.strictObject({ op: z.literal('apply'), runId, rowIds: z.array(rowId).min(1).max(500) }),
    z.strictObject({ op: z.literal('restore'), accountIds: z.array(accountId).min(1).max(100) }),
  ]),
]);

const counts = z.object({
  pending: count, match: count, mismatch: count, review: count, failed: count, unsupported: count, cancelled: count, interrupted: count,
});
export const modelTraceRunSchema = z.object({
  id: runId, origin: z.enum(['scheduled', 'manual']), startedAt: count, finishedAt: count.nullable(),
  mode: z.literal('disabled').nullish(),
  status: runStatus, reason: z.string().max(80).nullable(), total: count, counts,
});
const account = { accountId, provider, label: z.string().max(80) };
const evidence = z.object({ accepted: model.nullable(), candidate: model.nullable(), score: z.number().min(0).max(1),
  reason: z.string().max(80).nullable() });
const row = z.object({
  ...account, id: rowId, model, expected: model.nullable(), status: modelTraceStatusSchema, reason: z.string().max(80).nullable(),
  blocked: z.union([z.literal(0), z.literal(1), z.boolean()]), evidence: z.array(evidence).max(2).optional(),
  recovery: z.enum(['restored', 'restore_unconfirmed']).nullish(),
});
export const modelTraceReplySchema = z.union([
  z.object({ version: z.literal(1), manage: z.boolean(), active: runId.nullable(), scheduled: z.boolean(),
    disabledRecheck: z.boolean().optional(), accountPicker: z.boolean().optional(),
    history: z.array(modelTraceRunSchema).max(15), blocked: z.array(z.object({ ...account, at: count })) }),
  z.object({ providers: z.array(provider), models: z.array(model), accounts: count, total: count, supported: count,
    accountOptions: z.array(z.object({ id: accountId, label: z.string().max(320), enabled: z.boolean() })).optional(),
    selectedAccountIds: accountSelection }),
  z.object({ run: modelTraceRunSchema.nullable(), rows: z.array(row).max(60) }),
  z.object({ runId, reused: z.boolean() }),
  z.object({ stopped: z.boolean() }),
  z.object({ enabled: z.boolean() }),
  z.object({ results: z.array(z.object({ reference: z.union([rowId, accountId]), accountId: accountId.optional(),
    status: z.enum(['stale', 'duplicate', 'blocked', 'restored', 'failed']), reason: z.string().max(80).optional() })).max(500) }),
]);
export const modelTraceSummarySchema = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(false) }),
  z.strictObject({ available: z.literal(true), at: count.nullable(), total: count, anomalies: count }),
]);

export type ModelTraceRequest = z.infer<typeof modelTraceRequestSchema>;
export type ModelTraceReply = z.infer<typeof modelTraceReplySchema>;
export type ModelTraceRun = z.infer<typeof modelTraceRunSchema>;
export type ModelTraceSummary = z.infer<typeof modelTraceSummarySchema>;
