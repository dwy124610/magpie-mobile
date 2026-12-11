import { fileURLToPath } from 'node:url';
import { actionSchemas, nearestResetExpiry, quotaSchema, snapshotSchema } from '@magpie-mobile/protocol';
import type { ActionParams, MagpieStateSnapshot, QuotaAccount, QuotaUsage, Subscriptions } from '@magpie-mobile/protocol';
import { HostError } from './hostContract';

type AccountOverview = { quotas: QuotaAccount[]; quotaHistorySupported: boolean };
export type QuotaAnalysisReaders = {
  subscriptions(): Promise<Subscriptions>;
  usage(): Promise<MagpieStateSnapshot['usage']>;
  accounts?(): Promise<AccountOverview>;
  windowUsage?(params: ActionParams<'quota.usage'>): Promise<QuotaUsage>;
};

const accountRows = quotaSchema.array();

export async function quotaAnalysisResponse(path: URL, readers: QuotaAnalysisReaders, json: (data: unknown, status?: number) => Response) {
  const capturedAt = new Date().toISOString();
  try {
    switch (path.pathname) {
      case '/api/quota-analysis/subscriptions':
        return json({ capturedAt, subscriptions: await readers.subscriptions() });
      case '/api/quota-analysis/usage':
        return json({ capturedAt, usage: snapshotSchema.shape.usage.parse(await readers.usage()) });
      case '/api/quota-analysis/accounts': {
        if (!readers.accounts) break;
        const { quotas, quotaHistorySupported } = await readers.accounts();
        return json({ capturedAt, quotaHistorySupported, quotas: accountRows.parse(quotas.map(quota => ({
          ...quota, weight: undefined, accountHint: undefined,
          resets: quota.resets && { ...quota.resets, nearestExpiresAt: nearestResetExpiry(quota.resets),
            cards: quota.resets.cards?.map(({ window, expiresAt }) => ({ window, expiresAt })) },
        }))) });
      }
      case '/api/quota-analysis/window-usage': {
        if (!readers.windowUsage) break;
        const index = path.searchParams.get('windowIndex');
        const params = actionSchemas['quota.usage'].safeParse({
          accountPin: path.searchParams.get('accountPin'),
          windowName: path.searchParams.get('windowName'),
          windowIndex: index !== null && /^\d+$/.test(index) ? Number(index) : undefined,
        });
        if (!params.success) return json({ error: '请求的额度窗口无效', code: 'BAD_REQUEST' }, 400);
        return json({ capturedAt, quotaUsage: await readers.windowUsage(params.data) });
      }
    }
    return json({ error: '当前版本未提供这项额度分析', code: 'NOT_FOUND' }, 404);
  } catch (error) {
    const code = error instanceof HostError ? error.code : 'HOST_ERROR';
    const status = code === 'CONFLICT' ? 409 : code === 'FORBIDDEN' ? 403 : 503;
    return json({ error: error instanceof HostError ? error.message : '暂时无法读取本机额度分析数据', code }, status);
  }
}

let browserScript: Promise<Blob> | undefined;

export function quotaAnalysisScript(): Promise<Blob> {
  return browserScript ??= (async () => {
    const packaged = Bun.file(new URL('../page/quotaAnalysis.js', import.meta.url));
    if (await packaged.exists()) return packaged;
    const build = await Bun.build({ entrypoints: [fileURLToPath(new URL('../page/quotaAnalysis.ts', import.meta.url))],
      target: 'browser', format: 'iife' });
    if (!build.success || !build.outputs[0]) throw new Error('Could not build the quota analysis page script');
    return build.outputs[0];
  })().catch(error => { browserScript = undefined; throw error; });
}
