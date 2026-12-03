import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountRef, quotaCard, randomId } from '@magpie-mobile/protocol';
import { botFixture, FIXTURE_PRIMARY } from '../../../../scripts/bot-fixture';
import { advise, alternatives, availableCard, speedCard, traceCard } from './advisor';
import { BotStore } from './store';

test('recommends same-model B with known quota, excludes cooled C, and keeps unattributed pricing distinct', () => {
  const now = Date.parse('2026-12-03T05:30:00Z');
  const fixture = botFixture({ now: () => now, mode: 'all429' });
  const { state, host } = fixture;
  const target = accountRef(state.quotas[0]!, 'weekly', FIXTURE_PRIMARY);
  const options = alternatives(state, host.bot.models(), now, target);
  expect(options.map(item => [item.quota.accountPin, item.cooling])).toEqual([['seat-b', false], ['seat-c', true]]);
  const card = availableCard(state, host.bot.models(), now, target).card;
  expect(card).toMatchObject({ title: '备用号 B还有额度', actions: [{ accountPin: 'seat-b', kind: 'navigate' }] });
  expect(JSON.stringify(card)).toContain('冷却至');
  state.usage.today.costComplete = false;
  const random = (size: number) => new Uint8Array(size).fill(7);
  const quotas = quotaCard(state, { accountPin: 'seat-b' }, random);
  expect(quotas.actions?.[0]?.id).toBe(randomId(random));
  expect(quotas.sections.find(section => section.heading === '整机账单')?.rows[0]?.value).toBe('未计价');
  state.allowedProvider = 'commandcode-plan';
  expect(quotaCard(state).sections.some(section => section.heading === '整机账单')).toBe(false);
  expect(fixture.actions).toHaveLength(0);
});
test('pure snapshots serve all four presets within the local budget, with real prior samples and only business traces', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-advisor-test-'));
  const fixture = botFixture({ mode: 'all429' });
  try {
    const store = new BotStore(join(dir, 'state.json'));
    const start = performance.now();
    for (const preset of ['health', 'quotas', 'speed', 'config'] as const) {
      expect(advise(preset, fixture.state, fixture.host.bot.models(), store.current, fixture.host.bot.capabilities, Date.now()).card.title).toBeTruthy();
    }
    expect(performance.now() - start).toBeLessThan(50);
    const output = traceCard(fixture.traces);
    expect(JSON.stringify(output)).toContain('首跳 HTTP 429');
    expect(JSON.stringify(output)).toContain('160 ms');
    expect(JSON.stringify(output)).not.toMatch(/15000|99000/);
    expect(JSON.stringify(traceCard(fixture.traces.slice(1)))).toContain('原因未知');
    const at = new Date().toISOString();
    const history = speedCard([{ at, items: [
      { ok: true, model: FIXTURE_PRIMARY, displayLabel: 'A', accountPin: 'a', latencyMs: 111 },
      { ok: false, model: FIXTURE_PRIMARY, displayLabel: 'C', accountPin: 'c', errorText: 'HTTP 503' },
      { ok: true, model: FIXTURE_PRIMARY, displayLabel: 'B', accountPin: 'b', latencyMs: 69 },
    ] }]);
    expect(history.card).toMatchObject({ testedAt: at, items: [{ accountPin: 'b', fastest: true }, { accountPin: 'a' }, { accountPin: 'c', ok: false }] });
    expect(fixture.prompts).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
