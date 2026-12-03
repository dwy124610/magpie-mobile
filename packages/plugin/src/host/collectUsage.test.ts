import { expect, test } from 'bun:test';
import { Buffer } from 'node:buffer';
import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localDate, UsageReader } from './usage';

function line(t: Date, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ t: t.toISOString(), provider: 'fixture', agent: 'codex', model: 'fixture-model', status: 200,
    in: 120, out: 20, cache_read: 30, cache_write: 10, cost: 0.25, ...overrides }) + '\n';
}

async function isoFile(run: (file: string, reader: UsageReader) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'magpie-usage-'));
  try { await run(join(dir, 'usage.jsonl'), new UsageReader(dir)); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test('usage uses host-local day boundaries, cache-inclusive tokens and one logical call across retries', () => isoFile(async (file, reader) => {
  const today = new Date(2026, 2, 12, 12);
  const midnight = new Date(2026, 2, 12);
  await writeFile(file, [
    line(new Date(midnight.getTime() - 1)),
    line(midnight, { status: 503, handed_on: true, in: 10, out: 0, cache_read: 5, cache_write: 4, cost: 0.125, err: 'FIXTURE_ERROR' }),
    line(midnight), line(today, { agent: 'claude', model: 'other-model', in: 5, cache_read: 0, cache_write: 0, cost: undefined, status: 429 }),
    line(today, { status: 499, err_type: 'agent_canceled', err: 'the agent canceled the request', in: 0, out: 0, cache_read: 0, cache_write: 0, cost: undefined }),
    line(today, { rejected: true }), line(today, { source: 'probe' }), line(today, { provider: 'magpie' }), line(new Date(2026, 0, 10)),
  ].join(''));
  const result = await reader.read(today);
  expect(result.today).toMatchObject({ calls: 3, errors: 1, inputTokens: 184, outputTokens: 40, cacheReadTokens: 35, costUsd: 0.375 });
  expect(result.today.byAgent[0]).toMatchObject({ agent: 'codex', name: 'Codex', calls: 2, tokens: 199, costUsd: 0.375 });
  expect(result.today.byModel[1]).toMatchObject({ model: 'other-model', calls: 1, tokens: 25, costUsd: 0 });
  expect(result['7d'].dailyBars).toHaveLength(7);
  expect(result['7d'].dailyBars.at(-2)).toMatchObject({ date: localDate(new Date(2026, 2, 11)), calls: 1 });
  expect(result['7d'].dailyBars.at(-3)?.calls).toBe(0);
  expect(result['30d']).toMatchObject({ calls: 4, errors: 1, inputTokens: 344, outputTokens: 60, cacheReadTokens: 65, costUsd: 0.625 });
  expect(result['30d'].dailyBars).toHaveLength(30);
  expect(JSON.stringify(result)).not.toContain('FIXTURE_ERROR');
}));

test('usage distinguishes reported zero from missing prices at every aggregation level', () => isoFile(async (file, reader) => {
  const now = new Date(2026, 2, 12, 12);
  await writeFile(file, [
    line(new Date(2026, 2, 11, 12), { model: 'confirmed-free', cost: 0 }),
    line(now, { model: 'priced', cost: 0.25 }),
    line(now, { agent: 'opencode', model: 'missing', cost: undefined, handed_on: true }),
    line(now, { agent: 'opencode', model: 'missing', cost: null }),
    line(now, { agent: 'opencode', model: 'invalid', cost: -1 }),
  ].join(''));
  const state = await reader.read(now);
  expect(state.today).toMatchObject({ calls: 3, costUsd: 0.25, costComplete: false });
  expect(state['7d']).toMatchObject({ costUsd: 0.25, costComplete: false });
  expect(state['30d']).toMatchObject({ costUsd: 0.25, costComplete: false });
  expect(state['7d'].dailyBars.at(-2)).toMatchObject({ calls: 1, costUsd: 0, costComplete: true });
  expect(state['7d'].dailyBars.at(-3)).toMatchObject({ calls: 0, costUsd: 0, costComplete: true });
  expect(state['7d'].dailyBars.at(-1)).toMatchObject({ costUsd: 0.25, costComplete: false });
  expect(state.today.byModel).toEqual(expect.arrayContaining([
    expect.objectContaining({ model: 'priced', costUsd: 0.25, costComplete: true }),
    expect.objectContaining({ model: 'missing', costUsd: 0, costComplete: false }),
    expect.objectContaining({ model: 'invalid', costUsd: 0, costComplete: false }),
  ]));
  expect(state['7d'].byAgent).toEqual(expect.arrayContaining([
    expect.objectContaining({ agent: 'codex', costUsd: 0.25, costComplete: true }),
    expect.objectContaining({ agent: 'opencode', costUsd: 0, costComplete: false }),
  ]));
}));

test('usage reader resumes append-only byte offsets, then rebuilds after truncation or replacement', () => isoFile(async (file, reader) => {
  const now = new Date(2026, 5, 9, 12);
  const pending = Buffer.from(line(now, { model: '模型-bare' }));
  const split = pending.indexOf(Buffer.from('模')) + 1;
  await writeFile(file, Buffer.concat([Buffer.from('invalid JSON row\n'), Buffer.from(line(now)), pending.subarray(0, split)]));
  expect((await reader.read(now)).today.calls).toBe(1);
  await appendFile(file, pending.subarray(split));
  const both = await Promise.all([reader.read(now), reader.read(now)]);
  for (const result of both) {
    expect(result.today.calls).toBe(2);
    expect(result.today.byModel.some((r) => r.model === '模型-bare' && r.calls === 1)).toBe(true);
  }
  // A truncate/rewrite can regrow beyond the old byte offset before a poll.
  await writeFile(file, line(now, { model: 'after-truncate', note: 'x'.repeat(1000) }));
  expect((await reader.read(now)).today.byModel).toMatchObject([{ model: 'after-truncate', calls: 1 }]);
  await rename(file, `${file}.old`);
  await writeFile(file, line(now, { model: 'replacement' }));
  expect((await reader.read(now)).today.byModel).toMatchObject([{ model: 'replacement', calls: 1 }]);
  await rm(file);
  expect((await reader.read(now)).today.calls).toBe(0);
}));
