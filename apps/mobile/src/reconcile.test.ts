import { expect, test } from 'bun:test';
import type { LiveRouteTraceItem } from '@magpie-mobile/protocol';
import { mergeTraces, shareUnchanged } from './reconcile';

const trace = (routeId: string, second = 0): LiveRouteTraceItem => ({
  routeId, startedAt: new Date(Date.UTC(2026, 11, 3, 0, 0, second)).toISOString(), status: 'ok',
  agentId: 'qa', agentName: 'QA', requestedModel: 'fixture/model', attempts: [],
});

test('snapshot reconciliation preserves unchanged sections and removes stale optional values', () => {
  const before = { quotas: [{ accountPin: 'a', resets: { count: 2 } }, { accountPin: 'b' }], agents: [{ id: 'a', model: 'old' }] };
  const wire = structuredClone(before);
  wire.agents[0]!.model = 'new';
  const result = shareUnchanged(before, wire);
  expect(result).toEqual(wire);
  expect(result.quotas).toBe(before.quotas);
  expect(result.agents).not.toBe(before.agents);
  expect(before.agents[0]!.model).toBe('old');
  const removed = shareUnchanged(before.quotas, [{ accountPin: 'a' }, { accountPin: 'b' }]);
  expect(removed[0]).not.toHaveProperty('resets');
  expect(removed[1]).toBe(before.quotas[1]);
  expect(shareUnchanged(result, structuredClone(result))).toBe(result);
});

test('repeated trace batches are no-ops; updates preserve completed rows even after insertion', () => {
  const first = { inFlightCount: 0, items: [trace('a', 2), trace('b', 1)] };
  expect(mergeTraces(first, structuredClone(first))).toBe(first);
  const inserted = mergeTraces(first, { inFlightCount: 1, items: [{ ...trace('new', 3), status: 'in_flight' }] });
  expect(inserted.items[1]).toBe(first.items[0]);
  expect(inserted.items[2]).toBe(first.items[1]);
  const completed = mergeTraces(inserted, { inFlightCount: 0, items: [trace('new', 3)] });
  expect(completed.items[0]!.status).toBe('ok');
  expect(completed.items[1]).toBe(first.items[0]);
  expect(mergeTraces(completed, { inFlightCount: 2, items: [] }).items).toBe(completed.items);
});

test('legacy trace ordinals resolve only against a unique seat on the same provider', () => {
  const item = { ...trace('a'), servedProvider: 'fixture', servedAccountLabel: '账号 1',
    attempts: [{ provider: 'other', model: 'm', status: 200, accountLabel: '账号 1' }] };
  const quotas = [{ providerId: 'fixture', providerName: 'Fixture', accountPin: 'fixture-seat', kind: 'account' as const,
    displayLabel: '账号 1', accountHint: 'qa@example.invalid', enabled: true, signInStatus: 'ok' as const, windows: [] }];
  const merged = mergeTraces({ inFlightCount: 0, items: [] }, { inFlightCount: 0, items: [item] }, quotas);
  expect(merged.items[0]?.servedAccountLabel).toBe('qa@example.invalid');
  expect(merged.items[0]?.attempts[0]?.accountLabel).toBe('身份未提供');
});

test('trace history remains bounded to the latest 200 entries', () => {
  const result = mergeTraces({ inFlightCount: 0, items: [] }, {
    inFlightCount: 0, items: Array.from({ length: 210 }, (_, i) => trace(String(i), i)),
  });
  expect(result.items).toHaveLength(200);
  expect(result.items[0]!.routeId).toBe('209');
  expect(result.items[199]!.routeId).toBe('10');
});
