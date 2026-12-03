import type { MagpieStateSnapshot, UsageAggregateBucket } from '@magpie-mobile/protocol';
import { completeCost } from './cost';

export type UsagePeriod = keyof MagpieStateSnapshot['usage'];
export type QuotaAccount = MagpieStateSnapshot['quotas'][number];
type ResetBank = NonNullable<QuotaAccount['resets']>;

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

export function nearestResetExpiry(resets: ResetBank) {
  return resets.nearestExpiresAt ?? resets.cards?.reduce<string | undefined>((earliest, card) => {
    if (!card.expiresAt) return earliest;
    return !earliest || Date.parse(card.expiresAt) < Date.parse(earliest) ? card.expiresAt : earliest;
  }, undefined);
}
