import type { QuotaUsage, QuotaWindow } from '@magpie-mobile/protocol';
import { quotaUnit } from './quotaFamilies';

const minute = 60_000;
const hour = 60 * minute;

export type QuotaWindowForecast = {
  points: Array<{ at: number; remaining: number }>;
  resetAt: number;
  capacity: NonNullable<QuotaWindow['capacity']>;
  ratePerHour: number;
  exhaustedAt?: number;
};
export type QuotaForecastUnavailable = { reason: string };

export function forecastQuotaWindow(window: QuotaWindow, usage: QuotaUsage, now: number): QuotaWindowForecast | QuotaForecastUnavailable {
  const resetAt = Date.parse(window.resetsAt ?? '');
  const capacity = window.capacity;
  if (!Number.isFinite(resetAt) || resetAt <= now) return { reason: '暂无有效的下一次重置时间。' } as const;
  if (!capacity || quotaUnit(capacity.unit) !== '次' || window.aside || window.lane) {
    return { reason: '此窗口的余量无法按账号请求数换算。' } as const;
  }
  const bucketSize = usage.bucketMinutes * minute;
  const buckets = usage.buckets.filter(bucket =>
    Date.parse(bucket.endsAt) <= now && Date.parse(bucket.endsAt) - Date.parse(bucket.startsAt) === bucketSize).slice(-6);
  if (usage.scope !== 'window' || usage.partial || buckets.length < 2) {
    return { reason: '当前窗口的完整请求记录不足。' } as const;
  }

  const rate = buckets.reduce((total, bucket) => total + bucket.calls, 0) / (buckets.length * bucketSize);
  const zeroAt = capacity.remaining === 0 ? now : now + capacity.remaining / rate;
  const exhaustedAt = zeroAt <= resetAt ? zeroAt : undefined;
  const points = [{ at: now, remaining: capacity.remaining }];
  if (zeroAt > now && zeroAt < resetAt) points.push({ at: zeroAt, remaining: 0 });
  points.push({ at: resetAt, remaining: Math.max(0, capacity.remaining - rate * (resetAt - now)) });
  return { points, resetAt, capacity, ratePerHour: rate * hour, exhaustedAt };
}
