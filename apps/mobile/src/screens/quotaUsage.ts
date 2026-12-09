import type { QuotaAccount } from '@magpie-mobile/protocol';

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
