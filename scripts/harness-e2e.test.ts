import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORIGINAL_BOT_CHAT, randomId } from '@magpie-mobile/protocol';
import type { BotChatEvent, BotChatRequest } from '@magpie-mobile/protocol';
import { BotUpstreamError } from '../packages/plugin/src/bot/agent';
import { harnessPaths } from '../packages/plugin/src/bot/harness';
import type { Harness } from '../packages/plugin/src/bot/harness';
import { BotService } from '../packages/plugin/src/bot/service';
import { addMessage, BotStore } from '../packages/plugin/src/bot/store';
import { botFixture, FIXTURE_BACKUP, FIXTURE_PRIMARY } from './bot-fixture';

async function until(check: () => boolean, message: string) {
  const deadline = Date.now() + 15_000;
  while (!check() && Date.now() < deadline) await Bun.sleep(15);
  if (!check()) throw new Error(message);
}

function newFixture(harness?: Harness) {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-harness-test-'));
  const path = join(dir, 'bot.json');
  const fixture = botFixture();
  const events: BotChatEvent[] = [];
  const create = () => new BotService({ path, host: fixture.host, current: () => fixture.state,
    sample: async () => structuredClone(fixture.state), event: () => {}, chatEvent: event => events.push(event), harness });
  const service = create();
  service.store.edit(data => {
    data.config.primaryModel = FIXTURE_PRIMARY;
    data.config.fallbackModel = FIXTURE_BACKUP;
    return true;
  });
  const request = (params: BotChatRequest, id?: string) => service.chat.request(params, id);
  return { fixture, service, events, request, path, create, close: () => { service.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

const call = (id: string, name: string, args: object) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolReply = (...tool_calls: ReturnType<typeof call>[]) => ({ choices: [{ message: { tool_calls }, finish_reason: 'tool_calls' }] });
const reply = (content: string) => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
type ModelInput = { messages: Array<{ role: string; content: string; tool_call_id?: string }>;
  tools?: Array<{ function: { name: string } }> };

test.skipIf(!existsSync(harnessPaths().jar))('real Harness plans, loads a Skill, delegates, changes and streams through the host', async () => {
  const qa = newFixture();
  const calls: string[] = [];
  let usedSkill = false;
  let delegateHadReadOnly = false;
  let checkedBack = false;
  let initialPrimary = true;
  qa.fixture.host.bot.complete = async (target, payload, _timeout, stream) => {
    calls.push(target.model);
    const { messages, tools } = payload as ModelInput;
    const inputs = new Map(messages.filter(message => message.role === 'tool').map(message => [message.tool_call_id, message.content]));
    const child = messages.some(message => message.role === 'system' && message.content.includes('你是 Magpie 的额度与用量分析'));
    if (initialPrimary) { initialPrimary = false; throw new BotUpstreamError('受控主模型 HTTP 503', true); }
    if (child) {
      delegateHadReadOnly = !!tools?.some(tool => tool.function.name === 'read_quotas') &&
        !tools?.some(tool => ['apply_change', 'execute', 'agent_spawn'].includes(tool.function.name));
      if (!inputs.has('child-quota')) return toolReply(call('child-quota', 'read_quotas', { targets: ['a2'] }));
      return reply('备用号 B 的 5 小时窗口还有 65% 额度。');
    }
    if (messages.some(message => message.role === 'system' && /你是 Magpie 的(?:账号与配置巡检|路由与性能诊断)/u.test(message.content))) {
      return reply('请结合主任务读取的配置复核启用成员。');
    }
    if (!inputs.has('plan')) return toolReply(
      call('plan', 'todo_write', { todos: [{ content: '核对配置与备用额度', status: 'in_progress' }, { content: '办理并读回', status: 'pending' }] }),
      call('skill', 'load_skill_through_path', { skillId: 'config-recovery_classpath-skills', path: 'SKILL.md' }),
      call('delegate', 'agent_spawn', { agent_id: 'usage', task: '查 a2 的窗口余量。', timeout_seconds: 15 }),
      call('delegate-accounts', 'agent_spawn', { agent_id: 'accounts', task: '复核账号健康。', timeout_seconds: 15 }),
      call('delegate-over-limit', 'agent_spawn', { agent_id: 'routing', task: '并行检查路由。', timeout_seconds: 15 }),
    );
    usedSkill ||= inputs.get('skill')?.includes('配置恢复与复核') ?? false;
    if (!inputs.has('delegate-later')) return toolReply(
      call('delegate-later', 'agent_spawn', { agent_id: 'routing', task: '结合初步结果复核路由。', timeout_seconds: 15 }),
    );
    if (!inputs.has('before')) return toolReply(call('before', 'read_config', { targets: ['r1'] }));
    if (!inputs.has('change')) return toolReply(call('change', 'apply_change', { change: 'group_strategy', target: 'r1', value: 'order' }));
    if (!inputs.has('after')) return toolReply(call('after', 'read_config', { targets: ['r1'] }));
    checkedBack ||= inputs.get('after')?.includes('"strategy":"order"') ?? false;
    if (!inputs.has('finish')) return toolReply(call('finish', 'finish_answer', {}));
    stream?.chunk({ choices: [{ delta: { content: '测试路由组已恢复。' } }] });
    await Bun.sleep(120);
    stream?.chunk({ choices: [{ delta: { content: '备用号还有 65% 额度。' }, finish_reason: 'stop' }] });
  };
  try {
    const requestId = randomId();
    const send = { kind: 'send', text: '把测试路由组恢复成 Steady，复核启用成员。' } as const;
    const sent = await qa.request(send, requestId);
    expect(await qa.request(send, requestId)).toEqual(sent);
    await until(() => ['done', 'failed'].includes(qa.service.store.current.chatRuns[requestId]?.state ?? ''), 'real task timed out');
    const message = qa.service.store.current.messages.find(item => item.id === requestId);
    expect(qa.service.store.current.chatRuns[requestId]?.state).toBe('done');
    expect(message?.text).toContain('65%');
    expect(usedSkill).toBe(true);
    expect(delegateHadReadOnly).toBe(true);
    expect(checkedBack).toBe(true);
    expect(calls.slice(0, 2)).toEqual([FIXTURE_PRIMARY, FIXTURE_BACKUP]);
    expect(qa.fixture.actions.map(action => action.method)).toEqual(['group.update']);
    expect(qa.events.some(event => event.kind === 'text' && event.text === '测试路由组已恢复。')).toBe(true);
    expect(qa.service.store.current.chatRuns[requestId]?.steps.map(step => step.label).filter(label => label.startsWith('已委派')))
      .toEqual(['已委派额度与用量分析', '已委派账号与配置巡检', '已委派路由与性能诊断']);
    expect(qa.service.state().messages).toEqual([]);
    const reopened = await qa.create().chat.request({ kind: 'open', chatId: requestId });
    expect(reopened.kind === 'open' && reopened.items.at(-1)?.message.text).toContain('65%');
  } finally { qa.close(); }
}, 20_000);

test.skipIf(!existsSync(harnessPaths().jar))('stopping releases the real worker while a model response is pending', async () => {
  const qa = newFixture();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<undefined>();
  qa.fixture.host.bot.complete = async () => {
    started.resolve();
    return response.promise;
  };
  try {
    const sent = await qa.request({ kind: 'send', text: '查一下备用账号额度' });
    if (sent.kind !== 'sent') throw new Error('expected receipt');
    await started.promise;
    await qa.request({ kind: 'stop', chatId: sent.chatId, messageId: sent.messageId });
    await until(() => qa.service.chat.activeCount === 0, 'cancel did not release the real worker');
    expect(qa.service.store.current.chatRuns[sent.messageId]?.state).toBe('stopped');
    expect(qa.fixture.actions).toEqual([]);
  } finally {
    response.resolve(undefined);
    qa.close();
  }
}, 20_000);

test('protected steps wait for confirmation, expired and cancelled steps write nothing, and re-answer is read-only', async () => {
  let now = Date.now();
  const histories: string[][] = [];
  const outcomes: unknown[] = [];
  const harness: Harness = async (input, callbacks) => {
    histories.push(input.history.map(item => item.text));
    if (input.text.includes('删除')) {
      outcomes.push(await callbacks.tool('apply_change', { change: 'group_delete', target: 'r2' }, false));
      callbacks.text('已按 Mac 回执处理。');
    } else {
      if (input.readOnly) {
        expect(input.tools.some(tool => tool.name === 'apply_change')).toBe(false);
        await expect(callbacks.tool('apply_change', { change: 'group_delete', target: 'r2' }, false)).rejects.toThrow();
      }
      const value = await callbacks.tool('read_usage', { period: 'today' }, false);
      expect(value).toMatchObject({ result: { total: { costUsd: 0.2 } } });
      callbacks.text(input.readOnly ? '版本二，今日 $0.20。' : '版本一，今日 $0.20。');
    }
  };
  const qa = newFixture(harness);
  // Keep approval timing deterministic without waiting five minutes.
  const service = new BotService({ path: qa.path, host: qa.fixture.host, now: () => now,
    current: () => qa.fixture.state, sample: async () => structuredClone(qa.fixture.state), event: () => {}, harness });
  const start = async (chatId?: string) => {
    const result = await service.chat.request({ kind: 'send', chatId, text: '删除待删测试组' });
    if (result.kind !== 'sent') throw new Error('expected receipt');
    await until(() => service.store.current.chatRuns[result.messageId]?.state === 'waiting', 'did not wait for approval');
    return { ...result, approval: service.store.current.approvals.at(-1)! };
  };
  try {
    const first = await start();
    expect(qa.fixture.actions).toEqual([]);
    await service.request({ method: 'bot.confirmAction', params: { approvalId: first.approval.id, decision: 'cancel' } });
    await until(() => service.chat.activeCount === 0, 'cancel did not release the job');
    const second = await start(first.chatId);
    now = second.approval.expiresAt + 1;
    service.store.expire();
    await until(() => service.chat.activeCount === 0, 'expired approval did not release the job');
    expect(qa.fixture.actions).toEqual([]);
    const third = await start(first.chatId);
    await Promise.all([0, 1].map(() => service.request({ method: 'bot.confirmAction', params: { approvalId: third.approval.id, decision: 'confirm' } })));
    await until(() => service.chat.activeCount === 0, 'confirmation did not release the job');
    expect(qa.fixture.actions.map(action => action.method)).toEqual(['group.delete']);
    expect(outcomes).toMatchObject([{ state: 'cancelled' }, { state: 'expired' }, { state: 'confirmed' }]);
    const read = await service.chat.request({ kind: 'send', text: '今天费用是多少？' });
    if (read.kind !== 'sent') throw new Error('expected read');
    await until(() => service.chat.activeCount === 0, 'read did not finish');
    const regen = await service.chat.request({ kind: 'regenerate', chatId: read.chatId, messageId: read.messageId });
    if (regen.kind !== 'sent') throw new Error('expected new version');
    await until(() => service.chat.activeCount === 0, 'regeneration did not finish');
    const item = await service.chat.request({ kind: 'open', chatId: read.chatId });
    expect(item.kind === 'open' && item.items.at(-1)?.versions).toEqual([read.messageId, regen.messageId]);
    await service.chat.request({ kind: 'version', chatId: read.chatId, messageId: regen.messageId, versionId: read.messageId });
    const selected = await service.chat.request({ kind: 'open', chatId: read.chatId });
    expect(selected.kind === 'open' && selected.items.at(-1)?.message.text).toContain('版本一');
    await service.chat.request({ kind: 'send', chatId: read.chatId, text: '那缓存呢？' });
    await until(() => service.chat.activeCount === 0, 'follow-up did not finish');
    expect(histories.at(-1)?.at(-1)).toContain('版本一');
    await expect(service.chat.request({ kind: 'version', chatId: read.chatId, messageId: read.messageId,
      versionId: regen.messageId })).rejects.toThrow('最近一轮查询');
    expect(qa.fixture.actions).toHaveLength(1);
  } finally { service.stop(); qa.close(); }
});

test('stopping preserves partial output and previous chats stay isolated from the current turn', async () => {
  const inputHistory: string[][] = [];
  const harness: Harness = async (input, callbacks) => {
    inputHistory.push(input.history.map(item => item.text));
    callbacks.text('已看到当前额度。');
    if (input.text.includes('慢')) await new Promise<never>((_, reject) => callbacks.signal.addEventListener('abort', () => reject(callbacks.signal.reason), { once: true }));
  };
  const qa = newFixture(harness);
  try {
    const first = await qa.request({ kind: 'send', text: '查主力号 A 的额度' });
    if (first.kind !== 'sent') throw new Error('expected receipt');
    await until(() => qa.service.chat.activeCount === 0, 'first reply did not finish');
    const second = await qa.request({ kind: 'send', chatId: first.chatId, text: '那备用的呢？' });
    expect(second.kind).toBe('sent');
    await until(() => qa.service.chat.activeCount === 0, 'follow-up did not finish');
    const stop = await qa.request({ kind: 'send', text: '为什么变慢？' });
    if (stop.kind !== 'sent') throw new Error('expected stop receipt');
    await until(() => qa.events.some(event => event.kind === 'text' && event.messageId === stop.messageId), 'no partial answer');
    await qa.request({ kind: 'stop', chatId: stop.chatId, messageId: stop.messageId });
    await until(() => qa.service.chat.activeCount === 0, 'stop did not release the job');
    expect(qa.service.store.current.chatRuns[stop.messageId]?.state).toBe('stopped');
    expect(qa.service.store.current.messages.find(item => item.id === stop.messageId)?.text).toContain('已看到当前额度');
    expect(inputHistory.map(history => history.length)).toEqual([0, 2, 0]);
  } finally { qa.close(); }
});

test('v1 history opens in the original conversation and a submitted write is read back after restart', async () => {
  const qa = newFixture();
  try {
    const store = new BotStore(qa.path);
    let replyId = '';
    store.edit(data => {
      addMessage(data, { role: 'user', status: 'done', text: '旧问题' }, Date.now());
      replyId = addMessage(data, { role: 'assistant', status: 'done', text: '旧回答' }, Date.now()).id;
      return true;
    });
    const { chats: _chats, turns: _turns, chatRuns: _chatRuns, chatWrites: _chatWrites, ...legacy } = store.current;
    writeFileSync(qa.path, JSON.stringify({ ...legacy, version: 1 }));
    const migrated = qa.create();
    const opened = await migrated.chat.request({ kind: 'open', chatId: ORIGINAL_BOT_CHAT });
    expect(opened.kind === 'open' && opened.items.map(item => item.message.text)).toEqual(['旧问题', '旧回答']);
    migrated.store.edit(data => {
      data.chatRuns[replyId] = { state: 'running', steps: [], canRegenerate: false };
      data.chatWrites.push({ messageId: replyId, action: { method: 'account.update', params: { accountPin: 'seat-d', enabled: false } },
        preview: 'preview', state: 'submitted', prior: structuredClone(qa.fixture.state) });
      return true;
    });
    qa.fixture.state.quotas.find(quota => quota.accountPin === 'seat-d')!.enabled = false;
    const restarted = qa.create();
    restarted.observe(qa.fixture.state);
    expect(restarted.store.current.chatWrites[0]?.state).toBe('applied');
    expect(restarted.store.current.chatRuns[replyId]).toMatchObject({ state: 'failed', steps: [{ state: 'done', detail: '已从 Mac 读回复核' }] });
    expect(qa.fixture.actions).toHaveLength(0);
  } finally { qa.close(); }
});

test.skipIf(!existsSync(harnessPaths().jar))('streams reasoning_content, inline think tags and final markdown without requiring finish_answer', async () => {
  const qa = newFixture();
  qa.fixture.host.bot.complete = async (_target, payload, _timeout, stream) => {
    const { messages } = payload as ModelInput;
    const hasToolResult = messages.some(m => m.role === 'tool');
    if (!hasToolResult) {
      stream?.chunk({ choices: [{ delta: { reasoning_content: '先核对今日费用与缓存。' } }] });
      await Bun.sleep(60);
      stream?.chunk({ choices: [{ delta: { content: '我先查看一下今日用量数据。' } }] });
      await Bun.sleep(60);
      stream?.chunk({ choices: [{ delta: { tool_calls: [{ index: 0, ...call('usage-1', 'read_usage', { period: 'today' }) }] }, finish_reason: 'tool_calls' }] });
      return;
    }
    stream?.chunk({ choices: [{ delta: { content: '<think>核对结果：$0.20，直接输出 Markdown。</think>### 今日用量\n- **费用**：' } }] });
    await Bun.sleep(70);
    stream?.chunk({ choices: [{ delta: { content: '`$0.20`\n\n```sh\nmagpie quota status\n```' }, finish_reason: 'stop' }] });
  };
  try {
    const sent = await qa.request({ kind: 'send', text: '今天用了多少钱？' });
    if (sent.kind !== 'sent') throw new Error('expected receipt');
    await until(() => qa.service.chat.activeCount === 0, 'direct streaming reply timed out');
    const run = qa.service.store.current.chatRuns[sent.messageId];
    const message = qa.service.store.current.messages.find(item => item.id === sent.messageId);
    expect(run?.state).toBe('done');
    expect(run?.thinking).toContain('先核对今日费用与缓存');
    expect(run?.thinking).toContain('我先查看一下今日用量数据');
    expect(run?.thinking).toContain('核对结果：$0.20');
    expect(run?.thinkingMs).toBeGreaterThanOrEqual(0);
    expect(message?.text).toBe('### 今日用量\n- **费用**：`$0.20`\n\n```sh\nmagpie quota status\n```');
    expect(message?.text).not.toContain('<think>');
    expect(qa.events.some(event => event.kind === 'thinking' && event.thinking.includes('先核对今日费用与缓存'))).toBe(true);
    expect(qa.events.some(event => event.kind === 'text' && event.text.includes('### 今日用量'))).toBe(true);
  } finally { qa.close(); }
}, 20_000);

test('runs multiple chats concurrently and interrupts a stalled or same-chat task cleanly', async () => {
  const blockers = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const harness: Harness = async (input, callbacks) => {
    callbacks.thinking?.(`分析：${input.text}`);
    const gate = Promise.withResolvers<void>();
    blockers.set(input.id, gate);
    await Promise.race([
      gate.promise,
      new Promise<never>((_, reject) => callbacks.signal.addEventListener('abort', () => reject(callbacks.signal.reason), { once: true })),
    ]);
    callbacks.text(`完成：${input.text}`);
  };
  const qa = newFixture(harness);
  try {
    const first = await qa.request({ kind: 'send', text: '会话一的问题' });
    const second = await qa.request({ kind: 'send', text: '会话二的问题' });
    if (first.kind !== 'sent' || second.kind !== 'sent') throw new Error('expected concurrent receipts');
    expect(first.chatId).not.toBe(second.chatId);
    await until(() => blockers.has(first.messageId) && blockers.has(second.messageId), 'both concurrent chats did not start');
    expect(qa.service.chat.activeCount).toBe(2);

    // Same-chat send with interrupt replaces the running turn cleanly without throwing CONFLICT.
    const replaced = await qa.request({ kind: 'send', chatId: first.chatId, text: '打断后的新问题', interrupt: true });
    if (replaced.kind !== 'sent') throw new Error('expected interrupted receipt');
    await until(() => blockers.has(replaced.messageId), 'replacement turn did not start');
    expect(qa.service.store.current.chatRuns[first.messageId]?.state).toBe('stopped');

    blockers.get(second.messageId)?.resolve();
    blockers.get(replaced.messageId)?.resolve();
    await until(() => qa.service.chat.activeCount === 0, 'concurrent jobs did not settle');
    expect(qa.service.store.current.messages.find(m => m.id === second.messageId)?.text).toBe('完成：会话二的问题');
    expect(qa.service.store.current.messages.find(m => m.id === replaced.messageId)?.text).toBe('完成：打断后的新问题');
  } finally {
    for (const gate of blockers.values()) gate.resolve();
    qa.close();
  }
});
