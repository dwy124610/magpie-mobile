export type SubscriptionKind = '5h' | 'week';
export type SubscriptionPoint = { at: number; left: number; resetsAt?: number; start?: number };
export type SubscriptionWindow = {
  kind: SubscriptionKind;
  left?: number;
  readAt?: number;
  resetsAt?: number;
  history: SubscriptionPoint[];
};
export type SubscriptionForecast = { points: SubscriptionPoint[]; resetAt?: number; exhaustedAt?: number; ratePerHour?: number };

const minute = 60_000;
const hour = 60 * minute;
const settings = {
  '5h': { horizon: 5 * hour, history: 48 * hour, recent: 2 * hour, stale: 30 * minute, lead: hour },
  week: { horizon: 7 * 24 * hour, history: 7 * 24 * hour, recent: 24 * hour, stale: 6 * hour, lead: 24 * hour },
};

export const subscriptionAlertLead = (kind: SubscriptionKind) => settings[kind].lead;
export const subscriptionReadingStale = (kind: SubscriptionKind, readAt: number | undefined, now: number) =>
  readAt === undefined || !Number.isFinite(readAt) || readAt > now || now - readAt > settings[kind].stale;

const validPercent = (left: number): boolean => Number.isFinite(left) && left >= 0 && left <= 100;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2;
}

function sameCycle(previous: SubscriptionPoint, next: SubscriptionPoint): boolean {
  const matchingStart = previous.start !== undefined && previous.start === next.start;
  const matchingReset = previous.resetsAt !== undefined && previous.resetsAt === next.resetsAt;
  if (!(matchingStart || matchingReset)) return false;
  if (previous.start !== undefined && next.start !== undefined && !matchingStart) return false;
  if (previous.resetsAt !== undefined && next.resetsAt !== undefined && !matchingReset) return false;
  const start = next.start ?? previous.start;
  const reset = previous.resetsAt ?? next.resetsAt;
  return (start === undefined || previous.at >= start) && (reset === undefined || next.at < reset);
}

export function forecastSubscription(window: SubscriptionWindow, now: number): SubscriptionForecast | undefined {
  const { kind, readAt, left, resetsAt } = window;
  if (!Number.isFinite(now) || readAt === undefined || subscriptionReadingStale(kind, readAt, now) ||
    left === undefined || !validPercent(left) || resetsAt === undefined || !Number.isFinite(resetsAt) || resetsAt <= now) return undefined;

  const config = settings[kind];
  const byTime = new Map<number, SubscriptionPoint>();
  for (const point of window.history) {
    if (point.at >= now - config.history && point.at <= readAt && validPercent(point.left)) byTime.set(point.at, point);
  }
  byTime.set(readAt, { ...byTime.get(readAt), at: readAt, left, resetsAt });
  const history = [...byTime.values()].sort((a, b) => a.at - b.at);
  const rates: number[] = [];
  const recentRates: number[] = [];
  for (let i = 1; i < history.length; i++) {
    const previous = history[i - 1]!;
    const point = history[i]!;
    if (!sameCycle(previous, point) || point.left > previous.left) continue;
    const rate = (previous.left - point.left) / (point.at - previous.at);
    rates.push(rate);
    if (previous.at >= now - config.recent) recentRates.push(rate);
  }
  if (history.length < 3 || rates.length < 2) return undefined;

  const baseline = median(rates);
  const recent = recentRates.length ? median(recentRates) : baseline;
  // Integrate a consumption rate that approaches the historical median over time.
  const spent = (at: number) => baseline * (at - readAt) -
    (recent - baseline) * config.recent * Math.expm1(-(at - readAt) / config.recent);
  const end = now + config.horizon;
  const beforeReset = Math.min(resetsAt, end);
  const points: SubscriptionPoint[] = [];
  let exhaustedAt: number | undefined;
  function segment(from: number, to: number, initial: number, measuredAt: number) {
    const remaining = (at: number) => {
      const left = initial - (spent(at) - spent(measuredAt));
      return left <= 1e-9 ? 0 : left;
    };
    const startLeft = remaining(from);
    const endLeft = remaining(to);
    let reachesZero: number | undefined;
    if (startLeft === 0) {
      reachesZero = from;
    } else if (endLeft === 0) {
      let low = from;
      let high = to;
      while (high - low > 1) {
        const midpoint = Math.floor((low + high) / 2);
        if (remaining(midpoint) === 0) high = midpoint;
        else low = midpoint;
      }
      reachesZero = high;
    }
    if (reachesZero !== undefined) exhaustedAt ??= reachesZero;
    const sampleAt = new Set([from, to]);
    if (reachesZero !== undefined) sampleAt.add(reachesZero);
    for (let at = from + config.horizon / 48; at < to; at += config.horizon / 48) sampleAt.add(Math.round(at));
    for (const at of [...sampleAt].sort((a, b) => a - b)) points.push({ at, left: remaining(at) });
  }
  segment(now, beforeReset, left, readAt);
  if (end >= resetsAt) segment(resetsAt, end, 100, resetsAt);
  return { points, resetAt: resetsAt <= end ? resetsAt : undefined, exhaustedAt, ratePerHour: recent * hour };
}

export function projectSubscriptionGroup(forecasts: readonly (SubscriptionForecast | undefined)[], expectedCount: number, now: number) {
  const series = forecasts.flatMap(forecast => forecast?.points.length ? [forecast.points] : []);
  const changes = new Set([now]);
  for (const points of series) {
    changes.add(points.at(-1)!.at);
    for (let i = 1; i < points.length; i++) {
      if ((points[i - 1]!.left > 0) !== (points[i]!.left > 0)) changes.add(points[i]!.at);
    }
  }
  const points = [...changes].filter(at => at >= now).sort((a, b) => a - b).map(at => {
    const covered = series.filter(line => line[0]!.at <= at && line.at(-1)!.at >= at);
    return {
      at,
      available: covered.filter(line => {
        let i = line.length - 1;
        while (line[i]!.at > at) i--;
        return line[i]!.left > 0;
      }).length,
      known: covered.length,
    };
  });

  let start: number | undefined;
  let outage: { startsAt: number; endsAt: number } | undefined;
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    const next = points[i + 1];
    if (next && expectedCount > 0 && point.known === expectedCount && point.available === 0 && next.known === expectedCount) {
      start ??= point.at;
      if (next.at - start >= 15 * minute) outage = { startsAt: start, endsAt: next.at };
    } else if (outage) {
      break;
    } else {
      start = undefined;
    }
  }
  return { points, outage };
}
