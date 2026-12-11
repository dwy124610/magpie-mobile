import { snapshotSchema } from '@magpie-mobile/protocol';
import type { MagpieStateSnapshot, UsageAggregateBucket, UsageDay } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import type { MagpieHost } from '../hostContract';
import { requestJSON } from './access';
import { count, number, row, str, sumCounts } from './collectSafe';

type Usage = MagpieStateSnapshot['usage'];
type Sample = { until: number; usage: Usage };

function invalid(): never {
  throw new HostError('HOST_ERROR', '本机网关返回了无法核对的用量汇总');
}

function bucket(data: unknown): UsageAggregateBucket {
  const record = row(data);
  const calls = count(record.calls), errors = count(record.errors), input = count(record.input), output = count(record.output);
  const cacheRead = count(record.cache_read), cacheWrite = count(record.cache_write), unpriced = count(record.unpriced);
  const cost = number(record.cost);
  if (calls === undefined || errors === undefined || input === undefined || output === undefined || cacheRead === undefined ||
    cacheWrite === undefined || unpriced === undefined || cost === undefined) invalid();
  return { calls, errors, inputTokens: sumCounts(input, cacheRead, cacheWrite), outputTokens: output,
    cacheReadTokens: cacheRead, costUsd: cost, costComplete: unpriced === 0, byModel: [], byAgent: [] };
}

function period(data: Record<string, unknown>): Usage['7d'] {
  if (data.bucket !== 'day' || !Array.isArray(data.series)) invalid();
  const dailyBars: UsageDay[] = data.series.map(point => ({ date: str(row(point).time).slice(0, 10), ...bucket(point) }));
  return { ...bucket(data), dailyBars };
}

export function createMarketplaceHost(gatewayUrl: string): MagpieHost & { readUsage(): Promise<Usage> } {
  let sample: Sample | undefined;
  let pending: Promise<Usage> | undefined;
  const options = { gatewayUrl };
  async function summary(key: keyof Usage) {
    const response = row(await requestJSON(options, `/v1/magpie/usage?period=${key}`));
    if (response.period !== key) invalid();
    return response;
  }
  function readUsage(): Promise<Usage> {
    if (sample && performance.now() < sample.until) return Promise.resolve(sample.usage);
    return pending ??= Promise.all([summary('today'), summary('7d'), summary('30d')]).then(([today, week, month]) => {
      const usage = { today: bucket(today), '7d': period(week), '30d': period(month) };
      sample = { until: performance.now() + 10_000, usage };
      return usage;
    }).finally(() => { pending = undefined; });
  }
  return {
    usageOnly: true,
    readUsage,
    async collect(macInfo, revision) {
      return snapshotSchema.parse({ schemaVersion: 1, revision, capturedAt: new Date().toISOString(), macInfo, usageOnly: true,
        canUpdateAccounts: false, quotaHistorySupported: false, agents: [], profiles: [], recentSessions: [], seatHealth: [],
        quotas: [], providers: [], routingGroups: [], groupTemplates: [], providerPresets: [], usage: await readUsage() });
    },
    async traces() { return { inFlightCount: 0, items: [] }; },
    async execute() { throw new HostError('FORBIDDEN', '此版本只共享用量汇总'); },
  };
}
