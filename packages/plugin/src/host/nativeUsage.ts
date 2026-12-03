import type { MagpieStateSnapshot, UsageAggregateBucket, UsageDay } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import type { HostOptions } from './access';
import { readJSON, requestJSON } from './access';
import { agentIdOf, agentName, array, count, number, ref, row, str, sumCounts, sumValues } from './collectSafe';
import type { Row } from './collectSafe';

type Totals = Omit<UsageAggregateBucket, 'byModel' | 'byAgent'>;
export type SessionUsage = Pick<Totals, 'costUsd' | 'costComplete'> & { totalTokens: number };
export const sessionUsageKey = (agent: string, session: string) => JSON.stringify([agent, session]);
type Sample = { usage: MagpieStateSnapshot['usage']; sessions: ReadonlyMap<string, SessionUsage> };
function badUsage(): never { throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法核对的用量汇总'); }
const cacheMs = 10_000;
const empty = (): UsageAggregateBucket => ({ calls: 0, errors: 0, inputTokens: 0, outputTokens: 0,
  cacheReadTokens: 0, costUsd: 0, costComplete: true, byModel: [], byAgent: [] });

function totals(raw: Row): Totals {
  const fields = ['calls', 'errors', 'input', 'output', 'cache_read', 'cache_write', 'unpriced'] as const;
  const values = fields.map(field => count(raw[field]));
  const costUsd = number(raw.cost);
  if (values.some(value => value === undefined) || costUsd === undefined) badUsage();
  const [calls, errors, input, output, cacheRead, cacheWrite, unpriced] = values as number[];
  return { calls: calls!, errors: errors!, inputTokens: sumCounts(input!, cacheRead!, cacheWrite!), outputTokens: output!,
    cacheReadTokens: cacheRead!, costUsd, costComplete: unpriced === 0 };
}

function bucket(raw: Row): UsageAggregateBucket {
  if (!Array.isArray(raw.models) || !Array.isArray(raw.agents)) badUsage();
  type Rank = { calls: number; tokens: number; costUsd: number; costComplete: boolean };
  function ranks(values: unknown, identify: (value: Row) => string): Map<string, Rank> {
    const out = new Map<string, Rank>();
    for (const raw of array(values).map(row)) {
      const id = identify(raw), value = totals(raw), previous = out.get(id);
      const next = { calls: value.calls, tokens: sumCounts(value.inputTokens, value.outputTokens),
        costUsd: value.costUsd, costComplete: value.costComplete === true };
      out.set(id, previous ? { calls: sumCounts(previous.calls, next.calls), tokens: sumCounts(previous.tokens, next.tokens),
        costUsd: sumValues(previous.costUsd, next.costUsd), costComplete: previous.costComplete && next.costComplete } : next);
    }
    return out;
  }
  const models = ranks(raw.models, value => {
    const provider = ref(value.provider), model = ref(value.model);
    return provider && model ? `${provider}/${model}` : ref(value.id) ?? 'unknown';
  });
  const agents = ranks(raw.agents, value => agentIdOf(value.id));
  return { ...totals(raw), byModel: [...models].map(([model, value]) => ({ model, ...value })),
    byAgent: [...agents].map(([agent, value]) => ({ agent, name: agentName(agent), ...value })) };
}

function dailyPoints(summary: Row): Map<string, Totals> {
  if (summary.bucket !== 'day' || !Array.isArray(summary.series)) badUsage();
  const out = new Map<string, Totals>();
  for (const point of summary.series.map(row)) {
    // Native timeZone/dayStart define this calendar. Converting this timestamp
    // through JavaScript's local zone can move a bar onto the wrong day.
    const date = str(point.time).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || out.has(date)) badUsage();
    out.set(date, totals(point));
  }
  return out;
}

export class NativeUsageReader {
  #sample?: { until: number; value: Sample };
  #pending?: Promise<Sample>;
  #days = new Map<string, { stamp: string; bucket: UsageAggregateBucket }>();
  constructor(private readonly options: HostOptions) {}

  read(): Promise<Sample> {
    if (this.options.allowedProvider !== undefined) return Promise.reject(new HostError('UNAVAILABLE', '白名单模式不能调用原生全量用量接口'));
    if (this.#sample && performance.now() < this.#sample.until) return Promise.resolve(this.#sample.value);
    return this.#pending ??= this.#load().then(value => {
      this.#sample = { value, until: performance.now() + cacheMs };
      return value;
    }).finally(() => { this.#pending = undefined; });
  }

  async #summary(period: string): Promise<Row> {
    const summary = row(await requestJSON(this.options, `/v1/magpie/usage?${new URLSearchParams({ period })}`));
    if (summary.period !== period) badUsage();
    return summary;
  }

  async #load(): Promise<Sample> {
    const [today, week, month, all] = await Promise.all([
      this.#summary('today'), this.#summary('7d'), this.#summary('30d'), this.#summary('all'),
    ]);
    if (!today || !week || !month || !all || !Array.isArray(all.sessions)) badUsage();
    const monthPoints = dailyPoints(month), weekPoints = dailyPoints(week);
    const points = new Map([...monthPoints, ...weekPoints]);
    const dates = [...points.keys()].sort();
    const days = new Map<string, UsageDay>();
    let cursor = 0;
    // Initial history hydration is bounded. Subsequent polls reuse historical
    // days whose native totals and reporting-agent mapping did not change.
    const settings = row(await readJSON(this.options, 'settings.json'));
    const reporting = JSON.stringify([settings.clientAgents, settings.timeZone, settings.dayStart, settings.usageAliases]);
    await Promise.all(Array.from({ length: Math.min(4, dates.length) }, async () => {
      for (;;) {
        const date = dates[cursor++];
        if (date === undefined) return;
        const point = points.get(date)!;
        const stamp = JSON.stringify([point, reporting]);
        let detail: UsageAggregateBucket;
        if (!point.calls && !point.errors && !point.inputTokens && !point.outputTokens && !point.costUsd && point.costComplete) detail = empty();
        else if (this.#days.get(date)?.stamp === stamp) detail = this.#days.get(date)!.bucket;
        else {
          // Native periods accept inclusive ranges; a bare date silently
          // falls back to 30d and cannot represent a day's breakdown.
          detail = bucket(await this.#summary(`${date}..${date}`));
          this.#days.set(date, { stamp, bucket: detail });
        }
        days.set(date, { date, ...detail });
      }
    }));
    for (const date of this.#days.keys()) if (!points.has(date)) this.#days.delete(date);
    const bars = (points: Map<string, Totals>) => [...points.keys()].sort().map(date => days.get(date)!);
    const sessions = new Map<string, SessionUsage>();
    for (const group of all.sessions.map(row)) {
      const agent = str(group.agent), session = str(group.id);
      if (!agent || !session) continue;
      const value = totals(group);
      sessions.set(sessionUsageKey(agent, session), { costUsd: value.costUsd, costComplete: value.costComplete,
        totalTokens: sumCounts(value.inputTokens, value.outputTokens) });
    }
    return { usage: { today: bucket(today), '7d': { ...bucket(week), dailyBars: bars(weekPoints) },
      '30d': { ...bucket(month), dailyBars: bars(monthPoints) } }, sessions };
  }
}
