import { modelTraceReplySchema, modelTraceRunSchema } from '@magpie-mobile/protocol';
import type { ModelTraceRequest } from '@magpie-mobile/protocol';
import { HostError } from './hostContract';
import { modelTraceLocal, ModelTraceLocalError } from './modelTraceLocal';

export function createModelTraceCaller(configDir: string, providerLimit?: string) {
  return async (input: ModelTraceRequest) => {
    try {
      return modelTraceReplySchema.parse(await modelTraceLocal(configDir, 'mobile', { input, providerLimit }));
    } catch (error) {
      throw new HostError('UNAVAILABLE', error instanceof ModelTraceLocalError ? error.message : '请确认已绑定的电脑正在运行模型指纹插件。');
    }
  };
}

export async function latestModelTraceAlert(configDir: string) {
  const run = modelTraceRunSchema.safeParse(await modelTraceLocal(configDir, 'mobile', { input: { op: 'scheduledResult' } }));
  if (!run.success || !run.data.finishedAt || !(run.data.counts.mismatch || run.data.counts.failed || run.data.counts.interrupted ||
    run.data.status === 'failed' || run.data.status === 'interrupted')) return null;
  return { id: run.data.id, at: run.data.finishedAt };
}
