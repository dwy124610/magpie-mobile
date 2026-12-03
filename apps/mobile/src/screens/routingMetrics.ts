import type { LiveRouteTraceItem, MagpieStateSnapshot } from '@magpie-mobile/protocol';
import { shortProjectPath } from './accountDisplay';

export type Trace = LiveRouteTraceItem;
export type TraceGroupMode = 'timeline' | 'project' | 'provider';
export type TraceStatusFilter = 'all' | 'abnormal' | 'in_flight';

export function hasRetry(trace: Trace): boolean {
  return trace.attempts.length > 1;
}

export function isAbnormal(trace: Trace): boolean {
  return trace.status === 'error' || hasRetry(trace) || (trace.httpStatus ?? 0) >= 400
    || trace.attempts.some(attempt => typeof attempt.status === 'number' && attempt.status >= 400);
}

export interface TraceSummary {
  total: number;
  okCount: number;
  failoverCount: number;
  errorCount: number;
  inFlightCount: number;
  successRate: number;
  avgDurationMs?: number;
  avgTtftMs?: number;
  avgCacheHitPercent?: number;
  recentLatencies: number[];
}

export function summarizeTraces(items: readonly Trace[]): TraceSummary {
  let okCount = 0;
  let failoverCount = 0;
  let errorCount = 0;
  let inFlightCount = 0;
  let durationSum = 0;
  let durationCount = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let inputSum = 0;
  let cacheSum = 0;

  for (const trace of items) {
    if (trace.status === 'in_flight') {
      inFlightCount++;
    } else if (trace.status === 'error' || (trace.httpStatus ?? 0) >= 400) {
      errorCount++;
    } else if (hasRetry(trace)) {
      failoverCount++;
    } else {
      okCount++;
    }
    if (trace.durationMs !== undefined) {
      durationSum += trace.durationMs;
      durationCount++;
    }
    if (trace.ttftMs !== undefined) {
      ttftSum += trace.ttftMs;
      ttftCount++;
    }
    if (trace.inputTokens !== undefined && trace.cacheReadTokens !== undefined && trace.inputTokens > 0) {
      inputSum += trace.inputTokens;
      cacheSum += trace.cacheReadTokens;
    }
  }

  const completed = okCount + failoverCount + errorCount;
  const successRate = completed > 0 ? ((okCount + failoverCount) / completed) * 100 : 100;
  const recentLatencies = [...items]
    .filter(item => item.durationMs !== undefined)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    .slice(-14)
    .map(item => item.durationMs!);

  return {
    total: items.length,
    okCount,
    failoverCount,
    errorCount,
    inFlightCount,
    successRate,
    avgDurationMs: durationCount > 0 ? durationSum / durationCount : undefined,
    avgTtftMs: ttftCount > 0 ? ttftSum / ttftCount : undefined,
    avgCacheHitPercent: inputSum > 0 ? (cacheSum / inputSum) * 100 : undefined,
    recentLatencies,
  };
}

export function traceProviderKey(trace: Trace): string {
  if (trace.servedProvider) return trace.servedProvider;
  const slash = trace.requestedModel.indexOf('/');
  return slash > 0 ? trace.requestedModel.slice(0, slash) : '未分类供应商';
}

// Keep long directory names out of single-line native text layout. The filter key and detail view keep the full name.
export function compactProjectLabel(value: string): string {
  if (value.length <= 48) return value;
  const points = [...value];
  return points.length <= 48 ? value : points.slice(0, 24).join('') + '…' + points.slice(-23).join('');
}

export function traceProjectKey(trace: Trace): string {
  return shortProjectPath(trace.folder) || '未标注项目';
}

export function extractTraceDimensions(
  items: readonly Trace[],
  agents: MagpieStateSnapshot['agents'],
): { agents: Array<{ id: string; name: string }>; providers: string[]; projects: string[] } {
  const agentMap = new Map(agents.filter(entry => entry.installed).map(entry => [entry.id, entry.name]));
  const providers = new Set<string>();
  const projects = new Set<string>();
  for (const item of items) {
    if (!agentMap.has(item.agentId)) agentMap.set(item.agentId, item.agentName);
    if (item.servedProvider) providers.add(item.servedProvider);
    const folder = shortProjectPath(item.folder);
    if (folder) projects.add(folder);
  }
  return {
    agents: [...agentMap].map(([id, name]) => ({ id, name: name || id })),
    providers: [...providers].sort(),
    projects: [...projects].sort(),
  };
}

export interface TraceGroup {
  key: string;
  title: string;
  count: number;
  abnormalCount: number;
  avgMs?: number;
  items: Trace[];
}

export function groupTraces(items: readonly Trace[], mode: Exclude<TraceGroupMode, 'timeline'>): TraceGroup[] {
  const map = new Map<string, Trace[]>();
  for (const trace of items) {
    const key = mode === 'project' ? traceProjectKey(trace) : traceProviderKey(trace);
    const bucket = map.get(key);
    if (bucket) bucket.push(trace);
    else map.set(key, [trace]);
  }
  return [...map.entries()].map(([key, list]) => {
    const durations = list.flatMap(item => item.durationMs === undefined ? [] : [item.durationMs]);
    return {
      key,
      title: key,
      count: list.length,
      abnormalCount: list.filter(isAbnormal).length,
      avgMs: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : undefined,
      items: list,
    };
  }).sort((a, b) => Date.parse(b.items[0]?.startedAt ?? '') - Date.parse(a.items[0]?.startedAt ?? ''));
}

export function traceCachePercent(trace: Trace): number | undefined {
  if (trace.cacheReadTokens === undefined || trace.inputTokens === undefined || trace.inputTokens <= 0) return undefined;
  return Math.min(100, Math.round((trace.cacheReadTokens / trace.inputTokens) * 100));
}
