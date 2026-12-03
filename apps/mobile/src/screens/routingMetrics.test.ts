import { describe, expect, test } from 'bun:test';
import { compactProjectLabel, extractTraceDimensions, groupTraces, summarizeTraces, traceCachePercent } from './routingMetrics';
import type { Trace } from './routingMetrics';

const baseTrace = (overrides: Partial<Trace> = {}): Trace => ({
  routeId: 'r1',
  startedAt: '2026-12-03T12:00:00Z',
  status: 'ok',
  httpStatus: 200,
  agentId: 'codex',
  agentName: 'Codex',
  folder: '/Users/dev/work/app',
  requestedModel: 'openai/gpt-5',
  servedProvider: 'openai',
  servedModel: 'gpt-5',
  servedAccountLabel: 'alice@example.com',
  attempts: [{ provider: 'openai', model: 'gpt-5', status: 200, ms: 400 }],
  ttftMs: 120,
  durationMs: 400,
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadTokens: 600,
  ...overrides,
});

describe('routingMetrics', () => {
  test('summarizes success rate, latency, cache hit and sparkline samples', () => {
    const summary = summarizeTraces([
      baseTrace({ routeId: '1', startedAt: '2026-12-03T12:00:01Z', durationMs: 300, ttftMs: 100 }),
      baseTrace({
        routeId: '2', startedAt: '2026-12-03T12:00:02Z', durationMs: 900, ttftMs: 200,
        attempts: [{ provider: 'a', model: 'm', status: 429 }, { provider: 'b', model: 'm', status: 200 }],
      }),
      baseTrace({ routeId: '3', startedAt: '2026-12-03T12:00:03Z', status: 'error', httpStatus: 502, durationMs: 600, ttftMs: undefined, cacheReadTokens: undefined }),
    ]);
    expect(summary.okCount).toBe(1);
    expect(summary.failoverCount).toBe(1);
    expect(summary.errorCount).toBe(1);
    expect(Math.round(summary.successRate)).toBe(67);
    expect(summary.avgDurationMs).toBe(600);
    expect(summary.avgTtftMs).toBe(150);
    expect(summary.avgCacheHitPercent).toBe(60);
    expect(summary.recentLatencies).toEqual([300, 900, 600]);
  });

  test('extracts project/provider dimensions and groups cleanly', () => {
    const items = [
      baseTrace({ routeId: '1', folder: 'team/api', servedProvider: 'anthropic' }),
      baseTrace({ routeId: '2', folder: 'team/web', servedProvider: 'openai', status: 'error', httpStatus: 500 }),
      baseTrace({ routeId: '3', folder: 'team/api', servedProvider: 'anthropic' }),
    ];
    const dims = extractTraceDimensions(items, []);
    expect(dims.providers).toEqual(['anthropic', 'openai']);
    expect(dims.projects).toEqual(['team/api', 'team/web']);
    const reordered = extractTraceDimensions([items[1]!, items[0]!, items[2]!], []);
    expect(reordered.projects).toEqual(dims.projects);
    expect(reordered.providers).toEqual(dims.providers);
    const byProject = groupTraces(items, 'project');
    expect(byProject.find(g => g.key === 'team/api')?.count).toBe(2);
    expect(byProject.find(g => g.key === 'team/web')?.abnormalCount).toBe(1);
    expect(traceCachePercent(items[0]!)).toBe(60);
  });
});

test('compact project labels keep identifiable ends and leave full filter keys distinct', () => {
  const prefix = '📂'.repeat(24);
  const suffix = '目'.repeat(23);
  const first = prefix + '甲乙' + suffix;
  const second = prefix + '丙丁' + suffix;
  expect(compactProjectLabel(prefix)).toBe(prefix);
  expect(compactProjectLabel(first)).toBe(prefix + '…' + suffix);
  const rows = [baseTrace({ folder: first }), baseTrace({ folder: second })];
  expect(new Set(extractTraceDimensions(rows, []).projects)).toEqual(new Set([first, second]));
});
