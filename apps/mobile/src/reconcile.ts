import type { MagpieStateSnapshot, TraceBatch } from '@magpie-mobile/protocol';
import { formatAccountIdentity, isNumberedAccountLabel } from './screens/accountDisplay';

/** Reuse unchanged JSON branches so a fresh wire object doesn't invalidate every screen. */
export function shareUnchanged<T>(previous: T, next: T): T {
  if (Object.is(previous, next)) return previous;
  if (!previous || !next || typeof previous !== 'object' || typeof next !== 'object' ||
      Array.isArray(previous) !== Array.isArray(next)) return next;
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  const keys = Object.keys(after);
  let equal = keys.length === Object.keys(before).length;
  let result = after;
  for (const key of keys) {
    const value = shareUnchanged(before[key], after[key]);
    if (!Object.hasOwn(before, key) || value !== before[key]) equal = false;
    if (value !== after[key]) {
      if (result === after) result = (Array.isArray(next) ? [...next] : { ...after }) as Record<string, unknown>;
      Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  return equal ? previous : result as T;
}

export function mergeTraces(previous: TraceBatch, batch: TraceBatch, quotas: MagpieStateSnapshot['quotas'] = []): TraceBatch {
  function labelFor(provider: string | undefined, label: string | undefined) {
    if (!label || !isNumberedAccountLabel(label)) return label;
    const matches = quotas.filter(q => q.providerId === provider && q.displayLabel === label);
    return matches.length === 1 ? formatAccountIdentity(matches[0]!).primary : '身份未提供';
  }
  const old = new Map(previous.items.map(item => [item.routeId, item]));
  const traces = new Map(batch.items.map(item => {
    const servedAccountLabel = labelFor(item.servedProvider, item.servedAccountLabel);
    const attempts = item.attempts.map(attempt => {
      const accountLabel = labelFor(attempt.provider, attempt.accountLabel);
      return accountLabel === attempt.accountLabel ? attempt : { ...attempt, accountLabel };
    });
    const next = { ...item, attempts };
    if (servedAccountLabel !== item.servedAccountLabel) next.servedAccountLabel = servedAccountLabel;
    return [item.routeId, shareUnchanged(old.get(item.routeId), next)!];
  }));
  for (const item of previous.items) if (!traces.has(item.routeId)) traces.set(item.routeId, item);
  const items = [...traces.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).slice(0, 200);
  const sameItems = items.length === previous.items.length && items.every((item, i) => item === previous.items[i]);
  if (sameItems && batch.inFlightCount === previous.inFlightCount) return previous;
  return { inFlightCount: batch.inFlightCount, items: sameItems ? previous.items : items };
}
