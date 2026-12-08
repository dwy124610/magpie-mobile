import { expect, test } from 'bun:test';
import type { QuotaUsage, QuotaWindow } from '@magpie-mobile/protocol';
import { forecastQuotaWindow } from './quotaForecast';

const now = Date.parse('2026-12-09T08:00:00Z');
const iso = (offset: number) => new Date(now + offset).toISOString();
const usage: QuotaUsage = {
  scope: 'window', startsAt: iso(-120 * 60_000), endsAt: iso(0), bucketMinutes: 60, partial: false, calls: 30,
  buckets: [
    { startsAt: iso(-120 * 60_000), endsAt: iso(-60 * 60_000), calls: 10 },
    { startsAt: iso(-60 * 60_000), endsAt: iso(0), calls: 20 },
  ],
  projects: [], recent: [],
};
const window: QuotaWindow = {
  name: '5h', usedPercent: 70, resetsAt: iso(3 * 60 * 60_000),
  capacity: { unit: 'requests', limit: 100, remaining: 30 },
};

test('projects request capacity at the observed pace with an exact exhaustion point', () => {
  const forecast = forecastQuotaWindow(window, usage, now);
  if (!('points' in forecast)) throw new Error(forecast.reason);
  expect(forecast.ratePerHour).toBe(15);
  expect(forecast.points[0]).toEqual({ at: now, remaining: 30 });
  expect(forecast.points[forecast.points.length - 1]).toEqual({ at: now + 3 * 60 * 60_000, remaining: 0 });
  expect(forecast.exhaustedAt).toBe(now + 2 * 60 * 60_000);
  expect(forecast.points[1]).toEqual({ at: now + 2 * 60 * 60_000, remaining: 0 });
});

test('requires complete current-window history and comparable capacity', () => {
  const unavailable = (result: ReturnType<typeof forecastQuotaWindow>) => {
    if ('reason' in result) return result.reason;
    throw new Error('expected unavailable forecast');
  };
  expect(unavailable(forecastQuotaWindow(window, { ...usage, buckets: usage.buckets.slice(0, 1) }, now))).toContain('记录不足');
  expect(unavailable(forecastQuotaWindow(window, { ...usage, partial: true }, now))).toContain('记录不足');
  expect(unavailable(forecastQuotaWindow(window, { ...usage, scope: 'recent' }, now))).toContain('记录不足');
  expect(unavailable(forecastQuotaWindow({ ...window, lane: '限定模型' }, usage, now))).toContain('无法');
  expect(unavailable(forecastQuotaWindow({ ...window, capacity: { ...window.capacity!, unit: 'tokens' } }, usage, now))).toContain('无法');
  expect(unavailable(forecastQuotaWindow({ ...window, resetsAt: iso(-1) }, usage, now))).toContain('重置时间');
});

test('ignores an unfinished bucket and preserves zero-usage and zero-capacity readings', () => {
  const quiet = { ...usage, buckets: [...usage.buckets.map(bucket => ({ ...bucket, calls: 0 })),
    { startsAt: iso(0), endsAt: iso(60_000), calls: 30 }] };
  const forecast = forecastQuotaWindow(window, quiet, now + 60_000);
  if (!('points' in forecast)) throw new Error(forecast.reason);
  expect(forecast.ratePerHour).toBe(0);
  expect(forecast.points.at(-1)?.remaining).toBe(30);
  const exhausted = forecastQuotaWindow({ ...window, capacity: { ...window.capacity!, remaining: 0 } }, quiet, now + 60_000);
  if (!('points' in exhausted)) throw new Error(exhausted.reason);
  expect(exhausted.exhaustedAt).toBe(now + 60_000);
});
