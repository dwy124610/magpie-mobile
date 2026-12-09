import { expect, test } from 'bun:test';
import type { SubscriptionKind, Subscriptions, SubscriptionWindow } from '@magpie-mobile/protocol';
import { quotaFamilies } from './quotaFamilies';
import { familySubscriptions, forecastFamilyQuota } from './quotaForecast';

const now = Date.parse('2026-12-09T08:00:00Z');
const hour = 3_600_000;
const day = 24 * hour;
type Group = Subscriptions['groups'][number];

function reading(kind: SubscriptionKind, left: number, resetIn: number, spent: number): SubscriptionWindow {
  const step = kind === '5h' ? hour : day;
  const resetsAt = now + resetIn;
  return { kind, left, readAt: now, resetsAt, history: [2, 1].map(offset => ({
    at: now - offset * step, left: left + offset * spent, resetsAt,
  })) };
}

test('matches family providers and excludes providers shared by multiple families', () => {
  const families = quotaFamilies([
    { providerId: 'codex', accountPin: 'a' },
    { providerId: 'openai', accountPin: 'b' },
    { providerId: 'anthropic', accountPin: 'c' },
    { providerId: 'mixed', modelFamily: 'GPT', accountPin: 'd' },
    { providerId: 'mixed', modelFamily: 'Claude', accountPin: 'e' },
  ].map(account => ({ ...account, kind: 'account' as const, providerName: account.providerId,
    displayLabel: account.accountPin, enabled: true, signInStatus: 'ok' as const, windows: [] })));
  const groups = ['codex', 'openai', 'anthropic', 'mixed', 'other'].map(provider => ({
    id: provider, provider, comparable: true, accounts: [],
  }));
  const gpt = families.find(family => family.name === 'GPT')!;
  expect(familySubscriptions(gpt, families, { groups, historyAvailable: true }).map(group => group.provider)).toEqual(['codex', 'openai']);
});

test('averages consumption and preserves the jump at each account reset', () => {
  const groups: Group[] = [{ id: 'codex', provider: 'codex', comparable: true, accounts: [
    { id: 'a', windows: [reading('5h', 40, hour, 10), reading('week', 55, 3 * day, 5)] },
    { id: 'b', windows: [reading('5h', 40, 3 * hour, 20), reading('week', 65, 7 * day, 10)] },
  ] }];
  const short = forecastFamilyQuota(groups, '5h', now);
  expect([short.covered, short.total]).toEqual([2, 2]);
  expect(short.points[0]).toEqual({ at: now, value: 40 });
  expect(short.resets).toEqual([now + hour, now + 3 * hour]);
  const atFirstReset = short.points.filter(point => point.at === now + hour);
  expect(atFirstReset).toHaveLength(2);
  expect(atFirstReset[0]?.value).toBeCloseTo(25);
  expect(atFirstReset[1]?.value).toBeCloseTo(60);
  expect(short.points.find(point => point.at === now + 2 * hour)?.value).toBeCloseTo(45);
  const atSecondReset = short.points.filter(point => point.at === now + 3 * hour);
  expect(atSecondReset).toHaveLength(2);
  expect(atSecondReset[0]?.value).toBeCloseTo(40);
  expect(atSecondReset[1]?.value).toBeCloseTo(90);
  expect(short.points.at(-1)?.at).toBe(now + 5 * hour);

  const weekly = forecastFamilyQuota(groups, 'week', now);
  expect(weekly.points[0]).toEqual({ at: now, value: 60 });
  expect(weekly.resets).toEqual([now + 3 * day, now + 7 * day]);
  expect(weekly.points.filter(point => point.at === now + 7 * day)).toHaveLength(2);
  expect(weekly.points.at(-1)).toEqual({ at: now + 7 * day, value: 90 });
});

test('reports missing and stale history, ambiguous accounts and uncomparable groups as uncovered', () => {
  const window = reading('5h', 50, 4 * hour, 0);
  const groups: Group[] = [
    { id: 'first', provider: 'codex', comparable: true, accounts: [
      { id: 'valid', windows: [window] },
      { id: 'missing', windows: [{ ...window, history: [] }] },
      { id: 'stale', windows: [{ ...window, readAt: now - hour }] },
      { id: 'duplicate', windows: [window] },
    ] },
    { id: 'second', provider: 'codex', comparable: true, accounts: [{ id: 'duplicate', windows: [window] }] },
    { id: 'third', provider: 'openai', comparable: false, accounts: [{ id: 'uncomparable', windows: [window] }] },
  ];
  const short = forecastFamilyQuota(groups, '5h', now);
  expect([short.covered, short.total]).toEqual([1, 5]);
  expect(short.points[0]?.value).toBe(50);
  expect(short.points.at(-1)?.value).toBe(100);
  expect(forecastFamilyQuota(groups, 'week', now)).toEqual({ points: [], resets: [], covered: 0, total: 5 });
});
