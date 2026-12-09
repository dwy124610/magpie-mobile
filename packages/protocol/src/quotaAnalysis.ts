import { forecastSubscription } from './subscriptionForecast';
import type { SubscriptionKind, SubscriptionPoint, SubscriptionWindow } from './subscriptionForecast';
import type { Subscriptions } from './subscriptions';
import type { MagpieStateSnapshot, UsageAggregateBucket } from './state';

export type UsagePeriod = keyof MagpieStateSnapshot['usage'];
export type QuotaAccount = MagpieStateSnapshot['quotas'][number];
type ResetBank = NonNullable<QuotaAccount['resets']>;

export function quotaModelFamily(model: string): string | undefined {
  const names = model.toLowerCase().split('/');
  if (names.some(name => /^(?:gpt(?:[.-]|\d|$)|o[1-9](?:[-.]|$)|openai(?:[-_]|$)|codex(?:[-_]|$))/.test(name))) return 'GPT';
  if (names.some(name => /^(?:claude(?:[-_.]|$)|anthropic(?:[-_]|$))/.test(name))) return 'Claude';
  if (names.some(name => /^gemini(?:[-_.]|$)/.test(name))) return 'Gemini';
  if (names.some(name => /^deepseek(?:[-_.]|$)/.test(name))) return 'DeepSeek';
  return undefined;
}

export function quotaWindowMinutes(name: string): number | undefined {
  const normalized = name.trim().toLowerCase();
  if (['day', 'daily', 'today', '每日', '当日', '今日', '日额度'].includes(normalized)) return 24 * 60;
  if (['week', 'weekly', '本周', '每周', '周额度', '全模型周限额'].includes(normalized)) return 7 * 24 * 60;
  const match = normalized.match(/^(\d{1,3})[\s-]*(m|min(?:utes?)?|分钟|h|hr|hours?|小时|d|days?|天)(?:窗口|额度)?$/u);
  if (!match) return undefined;
  const unit = match[2]!;
  const scale = /^(d|天)/u.test(unit) ? 1440 : /^(h|小时)/u.test(unit) ? 60 : 1;
  const minutes = Number(match[1]) * scale;
  return minutes > 0 && minutes <= 31 * 1440 ? minutes : undefined;
}

export type QuotaFamily = { key: string; name: string; brand: string; accounts: QuotaAccount[] };
export type QuotaEstimate = { minutes: number; unit: string; lane: string; limit: number; remaining: number; accounts: number; relative: boolean };
export const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60;

export function quotaFamilies(quotas: readonly QuotaAccount[]): QuotaFamily[] {
  const result = new Map<string, QuotaFamily>();
  for (const account of quotas) {
    const family = account.modelFamily || quotaModelFamily(account.providerId);
    const key = family ? `family:${family}` : `provider:${account.providerId}`;
    const name = family || account.providerName || account.providerId;
    const group = result.get(key) ?? { key, name, brand: account.providerId, accounts: [] };
    group.accounts.push(account);
    result.set(key, group);
  }
  return [...result.values()].sort((a, b) => b.accounts.length - a.accounts.length || a.name.localeCompare(b.name));
}

export function quotaUnit(unit: string): string {
  if (/^(?:requests?|请求(?:次|数)?|次)$/iu.test(unit.trim())) return '次';
  if (/^tokens?$/iu.test(unit.trim())) return 'Token';
  return unit.trim();
}

export function windowLabel(minutes: number) {
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

export function familyEstimates(accounts: readonly QuotaAccount[], now: number): QuotaEstimate[] {
  const estimates = new Map<string, { estimate: QuotaEstimate; pools: Set<string>; accounts: Set<string> }>();
  for (const account of accounts) {
    if (!quotaAccountActive(account)) continue;
    for (const window of account.windows) {
      const minutes = quotaWindowMinutes(window.name);
      const capacity = window.capacity;
      const reset = Date.parse(window.resetsAt ?? '');
      if (!minutes || window.aside || !(reset > now && reset <= now + minutes * 60_000)) continue;
      const weekly = minutes === WEEKLY_WINDOW_MINUTES;
      const lane = window.lane ?? '';
      const readings = [];
      if (capacity && !weekly) readings.push({ ...capacity, unit: quotaUnit(capacity.unit), relative: false });
      const remainingPercent = window.usedPercent !== undefined ? 100 - window.usedPercent
        : weekly && capacity ? capacity.remaining / capacity.limit * 100 : undefined;
      if (remainingPercent !== undefined) readings.push({ unit: '%', limit: 100, remaining: remainingPercent, relative: true });
      for (const reading of readings) {
        const { unit, relative } = reading;
        const key = JSON.stringify([minutes, unit, lane, relative]);
        const pool = JSON.stringify([account.accountPin, relative ? '' : window.pool ?? '']);
        const entry = estimates.get(key) ?? {
          estimate: { minutes, unit, lane, limit: 0, remaining: 0, accounts: 0, relative },
          pools: new Set<string>(), accounts: new Set<string>(),
        };
        if (entry.pools.has(pool)) continue;
        entry.pools.add(pool);
        entry.accounts.add(account.accountPin);
        entry.estimate.limit += reading.limit;
        entry.estimate.remaining += Math.min(reading.limit, reading.remaining);
        entry.estimate.accounts = entry.accounts.size;
        estimates.set(key, entry);
      }
    }
  }
  const ranked = [...estimates.values()].map(entry => entry.estimate).sort((a, b) =>
    Number(b.minutes === 300) - Number(a.minutes === 300) || Number(a.relative) - Number(b.relative) ||
    b.accounts - a.accounts || a.minutes - b.minutes);
  const [primary] = ranked;
  if (!primary) return [];
  const weekly = ranked.find(estimate => estimate.minutes === WEEKLY_WINDOW_MINUTES);
  return weekly && weekly !== primary ? [primary, weekly] : [primary];
}

type SubscriptionGroup = Subscriptions['groups'][number];

export function familySubscriptions(family: QuotaFamily, families: readonly QuotaFamily[], data: Subscriptions) {
  const providers = new Set(family.accounts.map(account => account.providerId));
  // History is keyed by provider. A provider shared by two families has no unambiguous match.
  for (const other of families) {
    if (other.key !== family.key) for (const account of other.accounts) providers.delete(account.providerId);
  }
  return data.groups.filter(group => providers.has(group.provider));
}

function remainingAt(points: SubscriptionPoint[], at: number, beforeReset: boolean) {
  // All input forecasts span the same horizon. Equal timestamps are the two sides of a reset.
  const index = points.findIndex(point => point.at >= at);
  const right = points[index]!;
  if (right.at === at) {
    const next = points[index + 1];
    return !beforeReset && next?.at === at ? next.left : right.left;
  }
  const left = points[index - 1]!;
  return left.left + (right.left - left.left) * (at - left.at) / (right.at - left.at);
}

export function forecastFamilyQuota(groups: readonly SubscriptionGroup[], kind: SubscriptionKind, now: number) {
  const accounts = new Map<string, SubscriptionWindow | undefined>();
  for (const group of groups) {
    for (const { id, windows } of group.accounts) {
      // An account with more than one group has no unambiguous subscription window.
      const window = accounts.has(id) || !group.comparable ? undefined : windows.find(entry => entry.kind === kind);
      accounts.set(id, window);
    }
  }
  const forecasts = [...accounts.values()].flatMap(window => (window && forecastSubscription(window, now)) ?? []);
  const covered = forecasts.length;
  const total = accounts.size;
  const end = forecasts[0]?.points.at(-1)?.at ?? now;
  const resets = [...new Set(forecasts.flatMap(forecast => forecast.resetAt ?? []))].sort((a, b) => a - b);
  const points: Array<{ at: number; value: number }> = [];
  if (!covered || end <= now) return { points, resets, covered, total };

  const resetTimes = new Set(resets);
  const times = new Set([...resets, ...forecasts.flatMap(forecast => forecast.exhaustedAt ?? [])]);
  for (let i = 0; i <= 48; i++) times.add(Math.round(now + (end - now) * i / 48));
  const meanAt = (at: number, beforeReset: boolean) =>
    forecasts.reduce((sum, forecast) => sum + remainingAt(forecast.points, at, beforeReset), 0) / covered;

  for (const at of [...times].sort((a, b) => a - b)) {
    if (resetTimes.has(at)) points.push({ at, value: meanAt(at, true) });
    points.push({ at, value: meanAt(at, false) });
  }
  return { points, resets, covered, total };
}

export function toggleUsageDate(current: string | undefined, date: string) {
  return current === date ? undefined : date;
}

export function usageDetails(usage: MagpieStateSnapshot['usage'], period: UsagePeriod, selectedDate?: string) {
  const day = period !== 'today' && selectedDate
    ? usage[period].dailyBars.find(({ date }) => date === selectedDate)
    : undefined;
  const bucket: UsageAggregateBucket = day ?? usage[period];
  const costUsd = completeCost(bucket);
  function byConsumption(a: UsageAggregateBucket['byModel'][number] | UsageAggregateBucket['byAgent'][number], b: typeof a) {
    // Partial prices are not comparable across rows. Keep rankings useful by sorting by usage instead.
    return (costUsd === undefined ? 0 : b.costUsd - a.costUsd) || b.tokens - a.tokens || b.calls - a.calls;
  }
  return {
    date: day?.date,
    calls: bucket.calls,
    totalTokens: bucket.inputTokens + bucket.outputTokens,
    // The collector includes cached reads in inputTokens.
    cacheHitPercent: bucket.inputTokens > 0 ? 100 * bucket.cacheReadTokens / bucket.inputTokens : undefined,
    costUsd,
    models: [...bucket.byModel].sort(byConsumption),
    agents: [...bucket.byAgent].sort(byConsumption),
  };
}

export function quotaTone(usedPercent: number) {
  return usedPercent >= 95 ? 'danger' : usedPercent >= 80 ? 'warning' : 'success';
}

export function resetCountdown(resetsAt: string, now: number) {
  const seconds = Math.ceil((Date.parse(resetsAt) - now) / 1_000);
  if (seconds <= 0) return '已到重置时间';
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (hours >= 24) return `距重置 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
  if (hours > 0) return `距重置 ${hours} 小时 ${minutes} 分钟`;
  if (minutes > 0) return `距重置 ${minutes} 分钟`;
  return `距重置 ${seconds} 秒`;
}

export function nearestResetExpiry(resets: ResetBank) {
  return resets.nearestExpiresAt ?? resets.cards?.reduce<string | undefined>((earliest, card) => {
    if (!card.expiresAt) return earliest;
    return !earliest || Date.parse(card.expiresAt) < Date.parse(earliest) ? card.expiresAt : earliest;
  }, undefined);
}

export function completeCost({ costUsd, costComplete }: { costUsd: number; costComplete?: boolean }) {
  return costComplete === true ? costUsd : undefined;
}

export function costLabel(value: number | undefined) {
  if (value === undefined) return '未计价';
  if (value > 0 && value < 0.0001) return '< $0.0001';
  return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}

export function primaryWindowUsage(quota: QuotaAccount): { used: number; name: string } | undefined {
  const candidates = quota.windows.filter(w => w.usedPercent !== undefined && !w.aside);
  const pool = candidates.length ? candidates : quota.windows.filter(w => w.usedPercent !== undefined);
  if (!pool.length) return undefined;
  const peak = pool.reduce((best, cur) => (cur.usedPercent! > best.usedPercent! ? cur : best), pool[0]!);
  return { used: peak.usedPercent!, name: peak.name || '额度' };
}

export function quotaAccountActive(account: QuotaAccount): boolean {
  return account.enabled && account.signInStatus === 'ok';
}

export function quotaNeedsAttention(account: QuotaAccount): boolean {
  return !account.enabled || account.signInStatus === 'expired' || (primaryWindowUsage(account)?.used ?? 0) >= 80;
}

export function quotaAccountSummary(accounts: readonly QuotaAccount[]) {
  let enabled = 0, alerts = 0, totalResets = 0, checkinEnabled = 0, checkedIn = 0;
  const providers = new Map<string, string>();
  for (const account of accounts) {
    if (account.enabled) enabled++;
    if (quotaNeedsAttention(account)) alerts++;
    totalResets += account.resets?.count ?? 0;
    if (account.checkin?.enabled) {
      checkinEnabled++;
      if (account.checkin.checkedInToday) checkedIn++;
    }
    providers.set(account.providerId, account.providerName || account.providerId);
  }
  return { enabled, alerts, totalResets, checkinEnabled, checkedIn, providers: [...providers] };
}

export function hasQuotaAccountData(quota: QuotaAccount): boolean {
  return quota.kind === 'account' || Boolean(quota.planName || quota.windows.length || quota.checkin || quota.resets);
}

export function quotaPointIndex(points: readonly { at: number }[], at: number): number {
  const next = points.findIndex(point => point.at > at);
  return next < 0 ? points.length - 1 : Math.max(0, next - 1);
}

const resetWindows = [
  { key: '5h', field: 'fiveHour', label: '5 小时窗口', shortLabel: '5 小时' },
  { key: 'weekly', field: 'weekly', label: '周窗口', shortLabel: '周' },
  { key: 'team', field: 'team', label: '团队窗口', shortLabel: '团队' },
] as const;

type ResetWindow = (typeof resetWindows)[number]['key'];
export interface ResetChoice {
  key: ResetWindow | 'generic';
  label: string;
  shortLabel: string;
  count?: number;
  available: boolean;
}

function resetWindowKey(name?: string): ResetWindow | undefined {
  switch (name?.trim().toLowerCase().replace(/[\s_-]+/g, '').replace(/(?:window|窗口)$/, '')) {
    case '5h': case '5hour': case 'fivehour': case '5小时': return '5h';
    case 'week': case 'weekly': case '7d': case '7天': case '周': case '每周': return 'weekly';
    case 'team': case '团队': return 'team';
  }
}

export function resetChoices(quota: QuotaAccount): ResetChoice[] {
  const { resets } = quota;
  if (!resets) return [];
  if (!resets.byWindow) {
    const label = resets.team !== undefined ? '团队重置（供应商默认窗口）' : '通用重置（供应商默认窗口）';
    return [{ key: 'generic', label, shortLabel: '通用', count: resets.count, available: resets.count > 0 }];
  }
  // The summary is authoritative; older snapshots may list the individual cards instead.
  const listed = resets.cards?.map(card => resetWindowKey(card.window)) ?? [];
  const usedWindows = new Set(quota.windows.filter(window => !window.aside).map(window => resetWindowKey(window.name)));
  const choices = resetWindows.flatMap(({ key, field, label, shortLabel }) => {
    const listedCount = listed.filter(window => window === key).length;
    if (resets[field] === undefined && !usedWindows.has(key) && !listedCount) return [];
    return [{ key, label, shortLabel, count: resets[field] ?? (listedCount || undefined) }];
  });
  const knownCount = choices.reduce((sum, choice) => sum + (choice.count ?? 0), 0);
  return choices.map(choice => {
    const count = choice.count ?? (knownCount >= resets.count ? 0 : undefined);
    return { ...choice, count, available: resets.count > 0 && (count === undefined || count > 0) };
  });
}
