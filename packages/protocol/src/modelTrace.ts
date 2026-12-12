import { z } from 'zod';
import { count } from './state';

const provider = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,127}$/);
const accountId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const modelTraceRunIdSchema = z.uuid();
const runId = modelTraceRunIdSchema;
const model = z.string().max(230);
const rowId = count.min(1);
export const modelTraceStatusSchema = z.enum(['pending', 'match', 'mismatch', 'review', 'failed', 'unsupported', 'cancelled', 'interrupted']);
const runStatus = z.enum(['running', 'completed', 'failed', 'cancelled', 'interrupted']);
export const modelTraceResultStatusSchema = z.enum([
  'all', 'luna', 'review', 'mismatch', 'failed', 'unsupported', 'match', 'non_luna', 'recheck_unavailable',
  'pending', 'running', 'interrupted', 'cancelled',
]);
const resultOption = z.object({ status: modelTraceResultStatusSchema, label: z.string().max(40), count });
const compare = z.enum(['compared', 'unfinished', 'no_targets', 'no_baseline', 'bank_changed']);
const changeKind = z.enum(['restored', 'newLuna', 'continuing', 'modelRestored', 'incomparable']);
const changeReason = z.enum(['unfinished', 'no_targets', 'no_baseline', 'bank_changed', 'new_scope', 'removed_scope', 'model_changed', 'inconclusive']);
const verdict = z.object({ status: modelTraceResultStatusSchema, reason: z.string().max(80).nullable() });
export const modelTraceReportSchema = z.object({
  runId, startedAt: count, finishedAt: count, status: runStatus.exclude(['running']), reason: z.string().max(80).nullable(),
  baseline: z.object({ runId, startedAt: count }).nullable(), comparison: compare,
  accounts: count, total: count, counts: z.record(changeKind, count), results: z.array(resultOption).max(13),
});
export const modelTraceReportsSchema = z.object({
  reports: z.array(modelTraceReportSchema.extend({ sequence: count.min(1) })).max(40),
  nextAfter: count.min(1).nullable(),
});
const reportPage = z.object({
  report: modelTraceReportSchema.nullable(), nextAfter: count.min(1).nullable(),
  changes: z.array(z.object({
    accountId, label: z.string().max(80), model, kind: changeKind, reason: changeReason.nullable(),
    from: verdict.nullable(), to: verdict.nullable(),
  })).max(40),
});
const reportPrefix = 'inspection-report-';
export const inspectionReportMessageId = (id: string) => reportPrefix + runId.parse(id);
export function reportRunIdFromMessage(id: string) {
  return id.startsWith(reportPrefix) ? runId.safeParse(id.slice(reportPrefix.length)).data : undefined;
}
export type ModelTraceReport = z.infer<typeof modelTraceReportSchema>;
export type ModelTraceReportPage = z.infer<typeof reportPage>;
export type ModelTraceResultStatus = z.infer<typeof modelTraceResultStatusSchema>;
export type ModelTraceResultOption = z.infer<typeof resultOption>;
const scope = { provider: provider.optional(), model: model.optional(), accountId: accountId.optional() };
const accountSelection = z.array(accountId).max(500).nullish();
const modelSelection = z.array(model.min(1)).max(500);
const rowSelection = z.array(rowId).min(1).max(500);
const concurrencyLimit = z.number().int().min(1).max(6).nullable();
const inspection = { cron: z.string().max(128), models: modelSelection, accountIds: accountSelection };
export const modelTraceRequestSchema = z.union([
  z.strictObject({ op: z.literal('start'), mode: z.literal('disabled') }),
  z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('state') }),
    z.strictObject({ op: z.literal('preview'), ...scope, includeAccounts: z.boolean().optional(), accountIds: accountSelection, models: modelSelection.optional() }),
    z.strictObject({ op: z.literal('start'), ...scope, accountIds: accountSelection, models: modelSelection.optional() }),
    z.strictObject({ op: z.literal('details'), runId, after: count.optional(), status: modelTraceStatusSchema.optional(),
      resultStatus: modelTraceResultStatusSchema.optional() }),
    z.strictObject({ op: z.literal('inspectionReport'), runId, after: count.optional() }),
    z.strictObject({ op: z.literal('cancel'), runId }),
    z.strictObject({ op: z.literal('schedule'), enabled: z.boolean() }),
    z.strictObject({ op: z.literal('inspection'), cron: inspection.cron.optional(), models: modelSelection.optional(), accountIds: accountSelection }),
    z.strictObject({ op: z.literal('concurrency'), limit: concurrencyLimit.optional() }),
    z.strictObject({ op: z.literal('rerun'), runId, rowIds: rowSelection }),
    z.strictObject({ op: z.literal('guardConfig'), enabled: z.boolean().optional() }),
    z.strictObject({ op: z.literal('guardStop'), caseId: accountId, confirmed: z.literal(true) }),
    z.strictObject({ op: z.literal('apply'), runId, rowIds: rowSelection, confirmed: z.literal(true).optional() }),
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
  recovery: z.enum(['restored', 'restore_unconfirmed']).nullish(), resultStatus: modelTraceResultStatusSchema.optional(),
});
export const modelTraceReplySchema = z.union([
  z.object({ version: z.literal(1), manage: z.boolean(), active: runId.nullable(), scheduled: z.boolean(),
    disabledRecheck: z.boolean().optional(), accountPicker: z.boolean().optional(), resultViews: z.boolean().optional(), readOnly: z.boolean().optional(),
    mobileControls: z.literal(true).optional(), guardEnabled: z.boolean().optional(),
    progress: z.object({ total: count, completed: count, running: count, pending: count }).nullish(),
    guardHistory: z.array(z.object({
      id: accountId, accountId: accountId.nullish(), label: z.string().max(320), model: z.string().max(512),
      stage: z.string().max(32), at: z.string().max(80), detail: z.string().max(550),
    })).max(100).optional(),
    latestScheduled: modelTraceRunSchema.nullish(),
    history: z.array(modelTraceRunSchema).max(15), blocked: z.array(z.object({ ...account, at: count })) }),
  z.object({ providers: z.array(provider), models: z.array(model), accounts: count, total: count, supported: count,
    modelOptions: modelSelection.optional(),
    accountOptions: z.array(z.object({ id: accountId, label: z.string().max(320), enabled: z.boolean() })).optional(),
    selectedAccountIds: accountSelection }),
  z.object({ run: modelTraceRunSchema.nullable(), rows: z.array(row).max(60),
    nextAfter: count.min(1).nullable().optional(), resultOptions: z.array(resultOption).max(13).optional() }),
  reportPage,
  z.object(inspection),
  z.object({ limit: concurrencyLimit }),
  z.object({ runId: runId.nullable(), stale: z.array(rowId).max(500) }),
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
