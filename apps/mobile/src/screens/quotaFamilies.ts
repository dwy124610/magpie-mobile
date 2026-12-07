import { quotaModelFamily, quotaWindowMinutes } from '@magpie-mobile/protocol';
import type { QuotaAccount } from './quotaUsage';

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
    if (!account.enabled || account.signInStatus === 'expired') continue;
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
