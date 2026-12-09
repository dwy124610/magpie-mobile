import type { MagpieStateSnapshot } from '@magpie-mobile/protocol';
import { formatAccountIdentity } from './accountDisplay';

export type PoolAccount = MagpieStateSnapshot['quotas'][number];
export type PoolProvider = MagpieStateSnapshot['providers'][number];
export type PoolSeat = MagpieStateSnapshot['seatHealth'][number];
type Failures = MagpieStateSnapshot['inspectionFailures'];
export type PoolFilter = 'all' | 'issues' | 'account' | 'key';
export type ProviderGroup = { name: string; provider?: PoolProvider; accounts: PoolAccount[] };

export function buildProviderGroups(providers: readonly PoolProvider[], accounts: readonly PoolAccount[]): Array<[string, ProviderGroup]> {
  const groups = new Map<string, ProviderGroup>(providers.map(provider => [provider.providerId, {
    provider, name: provider.providerName || '供应商', accounts: [],
  }]));
  for (const account of accounts) {
    const group = groups.get(account.providerId);
    if (group) group.accounts.push(account);
    else groups.set(account.providerId, { name: account.providerName || '供应商', accounts: [account] });
  }
  return [...groups];
}

export function seatStatusForAccount(accountPin: string, seatHealth: readonly PoolSeat[]): PoolSeat | undefined {
  const seats = seatHealth.filter(seat => seat.accountPin === accountPin);
  return seats.find(seat => seat.highConcurrency) ?? seats.find(seat => seat.state === 'busy') ?? seats[0];
}

export function hasAccountIssue(account: PoolAccount, seatHealth: readonly PoolSeat[], failures?: Failures): boolean {
  return !account.enabled || account.signInStatus === 'expired' ||
    !!failures?.some(f => f.accountPin === account.accountPin && (!f.stage || ['queued', 'checking', 'pending_off', 'off'].includes(f.stage))) ||
    seatHealth.some(seat => seat.accountPin === account.accountPin && seat.highConcurrency);
}

export function summarizePool(
  providers: readonly PoolProvider[],
  accounts: readonly PoolAccount[],
  seatHealth: readonly PoolSeat[],
  failures?: Failures,
) {
  let enabledCount = 0;
  let issueCount = 0;
  let subscriptionCount = 0;
  let keyCount = 0;
  for (const account of accounts) {
    if (account.enabled && account.signInStatus === 'ok') enabledCount++;
    if (hasAccountIssue(account, seatHealth, failures)) issueCount++;
    if (account.kind === 'key') keyCount++;
    else subscriptionCount++;
  }
  const activeRate = accounts.length > 0 ? (enabledCount / accounts.length) * 100 : 0;
  return {
    providerCount: Math.max(providers.length, new Set(accounts.map(a => a.providerId)).size),
    accountCount: accounts.length,
    enabledCount,
    issueCount,
    subscriptionCount,
    keyCount,
    activeRate,
  };
}

export function filterProviderGroups(
  groups: ReadonlyArray<[string, ProviderGroup]>,
  filter: PoolFilter,
  seatHealth: readonly PoolSeat[],
  failures?: Failures,
): Array<[string, ProviderGroup]> {
  if (filter === 'all') return [...groups];
  return groups.flatMap(([providerId, group]) => {
    const accounts = group.accounts.filter(account => {
      if (filter === 'issues') return hasAccountIssue(account, seatHealth, failures);
      return account.kind === filter;
    });
    return accounts.length > 0 ? [[providerId, { ...group, accounts }] as [string, ProviderGroup]] : [];
  });
}

export function computeWeightShares(accounts: readonly PoolAccount[]): Array<{ accountPin: string; label: string; weight: number; sharePercent: number }> {
  const active = accounts.filter(a => a.enabled);
  const items = active.map(account => ({
    accountPin: account.accountPin,
    label: formatAccountIdentity(account).primary,
    weight: account.weight ?? 1,
  }));
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  if (total <= 0) return [];
  return items.map(item => ({
    ...item,
    sharePercent: (item.weight / total) * 100,
  }));
}
