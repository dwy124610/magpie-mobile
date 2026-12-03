import { expect, test } from 'bun:test';
import { botFixture, FIXTURE_BACKUP, FIXTURE_PRIMARY } from '../../../../scripts/bot-fixture';
import { BotUpstreamError, runAgent } from './agent';
import { defaultBotConfig } from './store';
import { References } from './tools';

const config = { ...defaultBotConfig, primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a', fallbackModel: FIXTURE_BACKUP, fallbackAccountPin: 'seat-b' };
test('503 switches once, after a timeout the model plans a single host write, and leaves the execution queue free', async () => {
  for (const mode of ['primary503', 'primaryTimeout'] as const) {
    const fixture = botFixture({ mode });
    const start = performance.now();
    const result = await runAgent(config, '把测试路由组恢复成 steady 稳健策略', new References(fixture.state, fixture.host.bot.models()),
      fixture.host.bot.complete, async () => ({}), 40);
    expect(result).toMatchObject({ servedModel: FIXTURE_BACKUP, fallbackUsed: true, intent: { kind: 'write',
      action: { method: 'group.update', params: { groupId: 'qa-broken', strategy: 'order' } } } });
    if (mode === 'primaryTimeout') expect(performance.now() - start).toBeGreaterThanOrEqual(35);
    expect(fixture.prompts.map(call => call.target)).toEqual([
      { model: FIXTURE_PRIMARY, accountPin: 'seat-a' }, { model: FIXTURE_BACKUP, accountPin: 'seat-b' },
    ]);
    expect(fixture.actions).toHaveLength(0);
  }
});

test('at most three tool uses across primary and backup and no unsafe tool argument replay', async () => {
  const fixture = botFixture();
  const sequence: string[] = [];
  let reads = 0;
  const reply = { choices: [{ message: { tool_calls: [{ id: 'fixture-tool', type: 'function',
    function: { name: 'lookup', arguments: '{"preset":"quotas"}' } }] } }] };
  let completeCalls = 0;
  const result = await runAgent(config, '请查额度', new References(fixture.state, fixture.host.bot.models()), async (target, payload) => {
    sequence.push(target.model);
    completeCalls++;
    if (completeCalls === 2) throw new BotUpstreamError('HTTP 429', true);
    if (!('tools' in payload)) return { choices: [{ message: { content: '额度已读取。' } }] };
    return reply;
  }, async () => { reads++; return { remaining: 65 }; });
  expect(reads).toBe(3);
  expect(sequence.filter(model => model === FIXTURE_PRIMARY)).toHaveLength(2);
  expect(result).toMatchObject({ fallbackUsed: true, text: '额度已读取。' });
});
