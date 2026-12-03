import { expect, test } from 'bun:test';
import { botFixture, FIXTURE_PRIMARY, FIXTURE_PROVIDER } from '../../../../scripts/bot-fixture';
import { modelSafeText, planChange, References } from './tools';
import { prepareWrite, readback, resetChoices } from './writes';

test('querying or mentioning a write does not authorize it, and same-name accounts require a choice', () => {
  const fixture = botFixture();
  const { state, host } = fixture;
  const plan = { change: 'account_enabled', target: 'a4', value: 'false' };
  const book = new References(state, host.bot.models());
  for (const query of ['哪个号还能用', '如果把工作号停用会怎样', '请总结工作号停用的记录', '先别把工作号停用', '把工作号停用吗？']) {
    expect(planChange(plan, query, book).kind).toBe('question');
  }
  expect(planChange(plan, '把工作号停用', book)).toEqual({ kind: 'write', action: { method: 'account.update', params: { accountPin: 'seat-d', enabled: false } } });
  expect(planChange({ ...plan, value: 'true' }, '把工作号停用', book).kind).toBe('question');
  state.quotas[1]!.displayLabel = '工作号';
  const ambiguous = planChange(plan, '把工作号停用', new References(state, host.bot.models()));
  expect(ambiguous).toMatchObject({ kind: 'question', choices: [{ action: { params: { accountPin: 'seat-b' } } }, { action: { params: { accountPin: 'seat-d' } } }] });
  expect(planChange({ change: 'checkin' }, '给工作号签到', book)).toMatchObject({ kind: 'question', text: expect.stringContaining('所有支持') });
  expect(fixture.actions).toHaveLength(0);
});

test('change preparation keeps host capabilities and actual before/after values', async () => {
  const fixture = botFixture();
  const { state, host } = fixture;
  const pin = 'seat-d';
  const action = { method: 'account.update', params: { accountPin: pin, enabled: false } } as const;
  const preview = prepareWrite(state, action, host.bot.capabilities, Date.now());
  expect(readback(preview, state)).toMatchObject({ matched: false, diffs: [{ before: '已启用', after: '已启用' }] });
  await host.execute(action);
  expect(readback(preview, state)).toEqual({ matched: true, diffs: [{ label: '账号状态', before: '已启用', after: '已停用' }] });
  expect(resetChoices(state, host.bot.capabilities.reset, 'seat-reset', Date.now()).map(w => w.id)).toEqual(['5h', 'weekly']);
  state.allowedProvider = FIXTURE_PROVIDER;
  expect(() => prepareWrite(state, action, host.bot.capabilities, Date.now())).toThrow('本机暂不支持修改此账号');
  expect(() => prepareWrite(state, { method: 'provider.setPoolAndPolicy', params: { providerId: 'codex', poolStrategy: 'smart' } },
    host.bot.capabilities, Date.now())).toThrow('只允许在指定供应商');
  const refs = new References(state, host.bot.models());
  expect(refs.entries.groups).toHaveLength(0);
  expect(refs.entries.accounts.every(entry => entry.provider === FIXTURE_PROVIDER)).toBe(true);
});
test('tool input excludes full account emails, credentials, and pasted fenced code', () => {
  const { state, host } = botFixture();
  state.quotas[0]!.displayLabel = 'alice@example.test';
  const refs = new References(state, host.bot.models());
  const raw = 'alice@example.test 还有额度吗？ api_key=opaque-secret-value Bearer samplevalue\n```ts\nconst rawPrivateCode = true;\n```';
  expect(refs.userText(raw)).toContain('a1');
  expect(JSON.stringify(refs.forModel(raw)) + refs.userText(raw)).not.toMatch(/alice|example\.test|opaque-secret-value|samplevalue|rawPrivateCode/);
  expect(modelSafeText('sk-dummyAuthorizerKey')).toBe('[凭据已省略]');
  expect(planChange({ change: 'agent_model', target: 'g1', value: FIXTURE_PRIMARY }, `把 OpenCode 轻量副槽模型切换为 ${FIXTURE_PRIMARY}`, refs))
    .toMatchObject({ kind: 'write', action: { method: 'agent.setModel', params: { agentId: 'opencode', slotId: 'small', model: FIXTURE_PRIMARY } } });
});
