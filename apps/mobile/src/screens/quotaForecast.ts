import { forecastSubscription } from '@magpie-mobile/protocol';
import type { SubscriptionKind, SubscriptionPoint, Subscriptions, SubscriptionWindow } from '@magpie-mobile/protocol';
import type { QuotaFamily } from './quotaFamilies';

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
