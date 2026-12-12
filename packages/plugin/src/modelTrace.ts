import { modelTraceReplySchema, modelTraceReportsSchema, modelTraceRunSchema } from '@magpie-mobile/protocol';
import type { ModelTraceRequest } from '@magpie-mobile/protocol';
import { HostError } from './hostContract';
import { modelTraceLocal, ModelTraceLocalError } from './modelTraceLocal';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function createModelTraceCaller(configDir: string, providerLimit?: string) {
  return async (input: ModelTraceRequest) => {
    try {
      const reply = await modelTraceLocal(configDir, 'mobile', { input, providerLimit }).catch(error => {
        if (!providerLimit && missing(error) && ['state', 'details', 'inspectionReport'].includes(input.op)) {
          return modelTraceLocal(configDir, 'reports', { input });
        }
        throw error;
      });
      const value = modelTraceReplySchema.parse(reply);
      if (input.op !== 'state' || !('version' in value) || providerLimit) return value;
      const recent = value.history.find(run => run.origin === 'scheduled' && run.status !== 'running');
      // Never widen a restricted or report-only session. The recent list is
      // truncated after ten runs and may be entirely manual.
      if (recent || value.readOnly) return { ...value, latestScheduled: recent ?? null };
      const latest = await modelTraceLocal(configDir, 'mobile', { input: { op: 'scheduledResult' } })
        .then(data => modelTraceRunSchema.safeParse(data).data, () => undefined);
      return { ...value, latestScheduled: latest?.origin === 'scheduled' && latest.status !== 'running' ? latest : null };
    } catch (error) {
      if (!(error instanceof ModelTraceLocalError)) {
        throw new HostError('UNAVAILABLE', '请确认配对 Mac 已运行模型指纹插件并开启手机操作桥接。');
      }
      const code = typeof error.code === 'string' ? error.code : '';
      throw new HostError(code === 'forbidden' || code === 'admin_required' ? 'FORBIDDEN'
        : code.endsWith('_busy') ? 'CONFLICT' : code.startsWith('invalid_') ? 'BAD_REQUEST' : 'UNAVAILABLE', error.message);
    }
  };
}

export async function readModelTraceReports(configDir: string, after: number) {
  try {
    const input = { op: 'inspectionReports', after };
    const reply = await modelTraceLocal(configDir, 'reports', { input }).catch(error => {
      if (!missing(error)) throw error;
      return modelTraceLocal(configDir, 'mobile', { input });
    });
    return modelTraceReportsSchema.parse(reply);
  } catch (error) {
    if (missing(error) || error instanceof ModelTraceLocalError && error.code === 'invalid_request') {
      return null;
    }
    throw error;
  }
}

export async function latestModelTraceAlert(configDir: string) {
  const run = modelTraceRunSchema.safeParse(await modelTraceLocal(configDir, 'mobile', { input: { op: 'scheduledResult' } }));
  if (!run.success || !run.data.finishedAt || !(run.data.counts.mismatch || run.data.counts.failed || run.data.counts.interrupted ||
    run.data.status === 'failed' || run.data.status === 'interrupted')) return null;
  return { id: run.data.id, at: run.data.finishedAt };
}
