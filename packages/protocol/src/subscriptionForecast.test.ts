import { expect, test } from 'bun:test';
import { forecastSubscription, projectSubscriptionGroup, subscriptionAlertLead, subscriptionReadingStale } from './subscriptionForecast';
import type { SubscriptionForecast, SubscriptionPoint, SubscriptionWindow } from './subscriptionForecast';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const now = Date.parse('2026-12-08T08:00:00Z');

function historyPoint(offset: number, left: number, reset: number): SubscriptionPoint {
  return { at: now + offset, left, resetsAt: now + reset };
}

function weeklyWindow(reset: number, left: number, dailySpend: number): SubscriptionWindow {
  return {
    kind: 'week', left, readAt: now, resetsAt: now + reset,
    history: [historyPoint(-2 * day, left + 2 * dailySpend, reset), historyPoint(-day, left + dailySpend, reset)],
  };
}

test('projects exhaustion, a flat zero section and an exact vertical reset', () => {
  const forecast = forecastSubscription(weeklyWindow(5 * day, 30, 15), now)!;
  expect(forecast.exhaustedAt).toBe(now + 2 * day);
  expect(forecast.resetAt).toBe(now + 5 * day);
  expect(forecast.ratePerHour).toBeCloseTo(15 / 24);
  expect(forecast.points.filter(point => point.at === forecast.resetAt).map(point => point.left)).toEqual([0, 100]);
  expect(forecast.points.at(-1)).toEqual({ at: now + 7 * day, left: 70 });
  expect(forecast.points.every(point => point.left >= 0 && point.left <= 100)).toBe(true);
});

test('changes the slope as recent consumption returns toward its historical level', () => {
  const reset = 5 * day;
  const forecast = forecastSubscription({
    ...weeklyWindow(reset, 50, 2),
    history: [historyPoint(-4 * day, 66, reset), historyPoint(-3 * day, 64, reset),
      historyPoint(-2 * day, 62, reset), historyPoint(-day, 60, reset)],
  }, now)!;
  const first = forecast.points[0]!.left - forecast.points[1]!.left;
  const second = forecast.points[1]!.left - forecast.points[2]!.left;
  expect(forecast.ratePerHour).toBeCloseTo(10 / 24);
  expect(first).toBeGreaterThan(second);
  expect(second).toBeGreaterThan(0);
});

test('ignores rate from a crossed reset, replenishment, and duplicate observations', () => {
  const reset = 3 * hour;
  const window: SubscriptionWindow = { kind: '5h', left: 70, readAt: now, resetsAt: now + reset, history: [
    historyPoint(-3 * hour, 100, -2 * hour),
    historyPoint(-150 * minute, 90, -2 * hour),
    historyPoint(-2 * hour, 60, reset),
    historyPoint(-hour, 90, reset),
    historyPoint(-hour, 90, reset),
  ] };
  // The old window and current window each have one usable decrease at 20 points per hour.
  const forecast = forecastSubscription(window, now)!;
  expect(forecast.points.filter(point => point.at === now + reset).map(point => point.left)).toEqual([10, 100]);
  expect(forecast.points.at(-1)?.left).toBe(60);
  expect(forecastSubscription({ ...window, history: window.history.slice(2) }, now)).toBeUndefined();
});

test('excludes stale, short, invalid and already-expired series from prediction', () => {
  const weekly = weeklyWindow(5 * day, 30, 15);
  expect(forecastSubscription({ ...weekly, readAt: now - 6 * hour - 1 }, now)).toBeUndefined();
  expect(forecastSubscription({ ...weekly, readAt: now + 1 }, now)).toBeUndefined();
  expect(forecastSubscription({ ...weekly, left: 101 }, now)).toBeUndefined();
  expect(forecastSubscription({ ...weekly, resetsAt: now }, now)).toBeUndefined();
  expect(forecastSubscription({ ...weekly, history: weekly.history.slice(0, 1) }, now)).toBeUndefined();
  expect(subscriptionReadingStale('5h', now - 30 * minute - 1, now)).toBe(true);
  expect(subscriptionReadingStale('5h', now - 30 * minute, now)).toBe(false);
  expect(subscriptionAlertLead('5h')).toBe(hour);
  expect(subscriptionAlertLead('week')).toBe(day);
});

function flatThen(changes: ReadonlyArray<readonly [number, number]>): SubscriptionForecast {
  return { points: changes.map(([offset, left]) => ({ at: now + offset, left })) };
}

test('staggered day 2 and day 5 resets keep an account available', () => {
  const a = forecastSubscription(weeklyWindow(5 * day, 30, 15), now);
  const b = forecastSubscription(weeklyWindow(2 * day, 15, 15), now);
  const group = projectSubscriptionGroup([a, b], 2, now);
  expect(group.points.find(point => point.at === now + 2 * day)).toEqual({ at: now + 2 * day, available: 1, known: 2 });
  expect(group.points.find(point => point.at === now + 5 * day)).toEqual({ at: now + 5 * day, available: 2, known: 2 });
  expect(group.points.every(point => point.available > 0)).toBe(true);
  expect(group.outage).toBeUndefined();
});

test('a group only alerts after fifteen continuous minutes of known zero capacity', () => {
  const a = flatThen([[0, 30], [10 * minute, 0], [hour, 0], [hour, 100], [2 * hour, 80]]);
  const b = flatThen([[0, 10], [30 * minute, 0], [2 * hour, 0]]);
  expect(projectSubscriptionGroup([a, b], 2, now).outage).toEqual({
    startsAt: now + 30 * minute, endsAt: now + hour,
  });
  expect(projectSubscriptionGroup([a, undefined], 2, now).outage).toBeUndefined();
  const short = flatThen([[0, 10], [14 * minute, 0], [28 * minute, 0], [28 * minute, 100]]);
  expect(projectSubscriptionGroup([short], 1, now).outage).toBeUndefined();
});
