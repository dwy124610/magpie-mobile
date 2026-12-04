import { expect, test } from 'bun:test';
import { z } from 'zod';
import {
  BOT_HISTORY_LIMIT, BOT_MESSAGE_BYTES, BOT_TEXT_LIMIT, MAX_ENVELOPE_BYTES, botCardSchema, botChatEventSchema, botChatRunSchema, botMessageSchema, botModelIdSchema,
  botResultMatches, botStateSchema, boundBotMessage, decrypt, encrypt, parseAction, randomId, rpcEventSchema, rpcReplySchema, snapshotPatchSchema, webRandom,
} from './index';
import type { BotCard, BotConfig, BotMessage, BotMethod } from './index';

const time = '2026-12-03T04:00:00Z';
const model = 'commandcode-plan/namespace/model-v1';
const channel = randomId();
const id = randomId();
const config: BotConfig = {
  enabled: true, primaryModel: model, macSystemNotify: false,
  rules: { cooldownAlert: true, quotaLowAlert: true, quotaLowThreshold: 90, resetWasteAlert: true,
    resetLeadMinutes: 30, resetUnderusedMax: 70, expiryAlert: true, resetCardLeadHours: 24, checkinAlert: true, checkinRemindHour: 13 },
};
const cursor = { revision: 2, readThrough: 1, summary: { enabled: true, unread: 0 } };
const cards: BotCard[] = [
  { cardType: 'alert', category: 'quota_low', severity: 'danger', title: '工作号耗尽', summary: '周额度已用完', status: 'active',
    actions: [{ id, kind: 'navigate', label: '查看备用号', to: 'quotas', accountPin: 'b' }] },
  { cardType: 'insight', topic: 'quota', title: '额度', sections: [{ heading: '备用号', rows: [{ label: '周窗口', value: '余 66%' }] }] },
  { cardType: 'speed_rank', title: '测速', items: [{ accountPin: 'b', displayLabel: '备用号', model, ok: true, latencyMs: 320 },
    { accountPin: 'c', displayLabel: '测试号', model, ok: false, errorText: 'HTTP 429' }], actions: [] },
  { cardType: 'advice', title: '体检', scoreSummary: '有可用的备用号', items: [] },
  { cardType: 'mutation', status: 'pending_confirm', title: '为工作号使用重置卡', approvalId: id, expiresAt: time, confirmLabel: '使用 1 张重置卡', diffs: [] },
];

test('five strict cards retain the account and action IDs and require confirmation details', () => {
  for (const card of cards) expect(botCardSchema.parse(card)).toEqual(card);
  expect(botCardSchema.safeParse({ ...cards[4], confirmLabel: undefined }).success).toBe(false);
  expect(botCardSchema.safeParse({ ...cards[0], actions: [{ id, kind: 'rpc', label: '停用', params: { accountPin: 'a' } }] }).success).toBe(false);
  for (const value of ['group/demo', 'auto', 'same', 'a/auto', 'a/same', 'a/', 'a/../model', 'A/b', 'a/b c']) {
    expect(botModelIdSchema.safeParse(value).success).toBe(false);
  }
  expect(botModelIdSchema.parse(model)).toBe(model);
});

test('bot methods have strict requests and method-specific replies', () => {
  const state = { ...cursor, config, models: [{ id: model, providerName: 'Command Code Plan', accounts: [{ accountPin: 'a', displayLabel: '工作号' }] }], messages: [] };
  const cases = {
    'bot.getState': [{}, { botState: state }],
    'bot.configure': [{ rules: { checkinAlert: false }, fallbackModel: null }, { botState: state }],
    'bot.selfTest': [{ slot: 'primary', target: { model, accountPin: 'a' } }, { botSelfTest: { ok: true, target: { model, accountPin: 'a' }, latencyMs: 42 } }],
    'bot.ask': [{ text: '额度', preset: 'quotas', messageId: id }, { botReceipt: { status: 'queued', messageId: id } }],
    'bot.runQuickAction': [{ messageId: id, actionId: id, window: 'weekly' }, { botReceipt: { status: 'choose_window', messageId: id,
      windows: [{ id: '5h', label: '5 小时' }, { id: 'weekly', label: '每周' }] } }],
    'bot.confirmAction': [{ approvalId: id, decision: 'cancel' }, { botOutcome: { status: 'cancelled', messageId: id } }],
    'bot.markRead': [{ upToMessageId: id }, { botCursor: cursor }],
    'bot.clear': [{}, { botCursor: cursor }],
    'bot.chat': [{ kind: 'list' }, { botChat: { kind: 'list', chats: [] } }],
    'bot.attachment': [{ kind: 'abort', id }, { botAttachment: { kind: 'ok', id } }],
  } satisfies Record<BotMethod, [object, object]>;
  for (const method of Object.keys(cases) as BotMethod[]) {
    const [params, result] = cases[method];
    expect<unknown>(parseAction(method, params)).toEqual({ method, params });
    expect(parseAction(method, { ...params, invented: true })).toBeUndefined();
    const reply = rpcReplySchema.parse({ kind: 'result', channel, seq: 1, id, result });
    expect('result' in reply && botResultMatches(method, reply.result)).toBe(true);
    expect(botResultMatches(method, {})).toBe(false);
    expect(rpcReplySchema.safeParse({ kind: 'result', channel, seq: 1, id, result: { ...result, ok: true } }).success).toBe(false);
  }
  expect(parseAction('bot.configure', { rules: { checkinRemindHour: 24 } })).toBeUndefined();
});

test('bounds a large snapshot card while retaining its visible first rows', () => {
  const row = { label: '额度时段'.repeat(35), value: '剩余额度"'.repeat(80), subtext: '账号可用'.repeat(80) };
  const sections = Array.from({ length: 12 }, (_, index) => ({
    heading: `账号 ${index + 1}`, rows: Array.from({ length: 30 }, () => row),
  }));
  const message: BotMessage = { id, order: 1, createdAt: time, role: 'assistant', status: 'done',
    card: { cardType: 'insight', topic: 'quota', title: '额度', sections } };
  const trimmed = boundBotMessage(message);
  expect(new TextEncoder().encode(JSON.stringify(trimmed)).byteLength).toBeLessThanOrEqual(BOT_MESSAGE_BYTES);
  expect(trimmed.card?.cardType === 'insight' && trimmed.card.sections[0]?.rows[0]).toEqual(row);
  expect(sections[0]?.rows).toHaveLength(30);
});

test('50 near-budget messages and a large catalog encrypt within the existing frame limit', () => {
  const calculate = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  const text = '你好"\u0000'.repeat(40);
  const rows = Array.from({ length: 30 }, () => ({ label: '额度', value: text, subtext: text }));
  const messages = Array.from({ length: BOT_HISTORY_LIMIT }, (_, index) => {
    const target: typeof rows = [];
    const message = { id: randomId(), order: index + 1, createdAt: time, role: 'assistant', status: 'done', text,
      card: { cardType: 'insight', topic: 'quota', title: '近边界样本', sections: [{ heading: '明细', rows: target }] } } satisfies BotMessage;
    for (const row of rows) {
      target.push(row);
      if (calculate(message) > BOT_MESSAGE_BYTES) { target.pop(); break; }
    }
    expect(calculate(message)).toBeGreaterThan(BOT_MESSAGE_BYTES - 1500);
    return botMessageSchema.parse(message);
  });
  const models = Array.from({ length: 320 }, (_, i) => ({ id: `vendor/model-${i}`, providerName: '模型供应商',
    accounts: Array.from({ length: 11 }, (_, n) => ({ accountPin: `seat-${n}`, displayLabel: '工作账号'.repeat(5) })) }));
  expect(calculate(models)).toBeGreaterThan(300_000);
  const botState = botStateSchema.parse({ ...cursor, config, models, messages });
  const reply = { kind: 'result', channel, seq: 1, id, result: { botState } } as const;
  const key = webRandom(32);
  const envelope = encrypt(key, channel, id, reply);
  expect(calculate(envelope)).toBeLessThan(MAX_ENVELOPE_BYTES);
  expect(envelope.ct).not.toContain('工作账号');
  expect(rpcReplySchema.parse(decrypt(key, envelope, channel, id))).toEqual(reply);
});

test('legacy state patches strip the summary and existing event frame sequences parse', () => {
  const header = { kind: z.literal('event'), channel: z.string(), seq: z.number() };
  const v1 = z.union([
    z.strictObject({ ...header, method: z.literal('state.sync'), params: z.strictObject({
      patch: snapshotPatchSchema.omit({ botSummary: true }), revision: z.number(),
    }) }),
    z.strictObject({ ...header, method: z.literal('trace.batch'), params: z.strictObject({
      inFlightCount: z.number(), items: z.array(z.unknown()),
    }) }),
  ]);
  const base = { kind: 'event', channel } as const;
  const frames = [
    { ...base, seq: 1, method: 'state.sync', params: { patch: { botSummary: cursor.summary, profiles: [] }, revision: 2 } },
    { ...base, seq: 2, method: 'trace.batch', params: { inFlightCount: 0, items: [] } },
  ];
  expect(frames.map(frame => v1.parse(frame).seq)).toEqual([1, 2]);
  expect(v1.parse(frames[0]).params).toEqual({ patch: { profiles: [] }, revision: 2 });
  const event = { ...base, seq: 2, method: 'bot.event', params: { ...cursor, kind: 'read.updated' } } as const;
  expect(v1.safeParse(event).success).toBe(false);
  expect(rpcEventSchema.parse(event)).toEqual(event);
});

test('supports streaming thinking events, persisted reasoning runs and bounded markdown text up to 4000 chars', () => {
  const longMarkdown = `${'### 汇总\n- **账号 A**：剩余 `75%`\n'.repeat(120)}`;
  expect(longMarkdown.length).toBeLessThanOrEqual(BOT_TEXT_LIMIT);
  const message = boundBotMessage({ id, order: 1, createdAt: time, role: 'assistant', status: 'done', text: longMarkdown });
  expect(message.text).toBe(longMarkdown);
  expect(new TextEncoder().encode(JSON.stringify(message)).byteLength).toBeLessThanOrEqual(BOT_MESSAGE_BYTES);

  const thinkingEvent = botChatEventSchema.parse({ kind: 'thinking', chatId: id, messageId: id, thinking: '正在比对额度窗口…', thinkingMs: 1450 });
  expect(thinkingEvent.kind).toBe('thinking');
  const textEvent = botChatEventSchema.parse({ kind: 'text', chatId: id, messageId: id, text: longMarkdown, thinkingMs: 1800 });
  expect(textEvent.kind).toBe('text');
  const run = botChatRunSchema.parse({ state: 'done', steps: [], canRegenerate: true, thinking: '推理依据', thinkingMs: 1800 });
  expect(run.thinkingMs).toBe(1800);
});
