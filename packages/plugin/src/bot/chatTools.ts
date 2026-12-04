import { z } from 'zod';
import { accountRef, allowedQuotas, businessWindows } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { alternatives, speedCard, traceCard } from './advisor';
import type { BotTrace } from './advisor';
import type { BotData } from './store';
import { changeSchema, modelSafeText, References, replySafeText } from './tools';
import type { SpeedScope } from './types';

const ref = z.string().regex(/^[apgfrm][1-9][0-9]{0,5}$/);
const scope = z.strictObject({ targets: z.array(ref).max(8).optional() });
const live = z.strictObject({ target: ref.optional() });
const usage = scope.extend({ period: z.enum(['today', '7d', '30d']).optional() });
const reads = {
  read_quotas: ['查账号额度窗口、剩余和重置时间，可以比较多个账号或供应商。', scope],
  read_usage: ['读取今日、近 7 天或近 30 天的调用、Token、费用和缓存，支持比较模型和 Agent。', usage],
  read_accounts: ['查看账号启停、登录、签到、重置卡、冷却与可替代席位。', scope],
  read_config: ['读取 Profile、Agent 模型槽、号池策略、路由规则与启用成员。', scope],
  read_traces: ['查看可归因的最近业务请求、首跳、首 Token、状态和耗时，可以指定 Agent 或模型。', scope],
  read_speed: ['查询历史测速样本，按可比较的真实延迟显示。', scope],
} as const;
const operations = {
  refresh_quotas: ['仅在用户明确要求刷新指定供应商时拉取配额。', live],
  measure_speed: ['仅在用户授权现场测速时执行，明确账号、模型、供应商或全号池范围。', live],
  apply_change: ['提交用户明确授权的改动。使用短引用指定对象，开关值用 true 或 false，Steady 路由策略值用 order。', changeSchema],
} as const;
export const chatToolLabels: Record<string, string> = {
  read_quotas: '读取额度窗口', read_usage: '核对用量和费用', read_accounts: '检查账号状态', read_config: '核对配置',
  read_traces: '检查业务请求轨迹', read_speed: '查看历史测速', refresh_quotas: '刷新额度',
  measure_speed: '现场测速', apply_change: '办理并读回',
};
export function chatTools(readOnly: boolean) {
  return Object.entries(readOnly ? reads : { ...reads, ...operations }).map(([name, [description, validator]]) => ({
    name, description, schema: z.toJSONSchema(validator, { io: 'input' }), read: Object.hasOwn(reads, name),
  }));
}

export function liveTarget(input: unknown, refs: References): SpeedScope {
  const parsed = live.safeParse(input);
  if (!parsed.success) throw new HostError('BAD_REQUEST', '请选择本轮有效的短引用。');
  return refs.projectionScope(parsed.data.target);
}

export function modelFacts(value: unknown, refs: References): unknown {
  if (typeof value === 'string') return refs.userText(value);
  if (Array.isArray(value)) return value.map(item => modelFacts(item, refs));
  if (!value || typeof value !== 'object') return value;
  const excluded = ['id', 'accountPin', 'restKey', 'routeId', 'actions', 'applyAction', 'folder', 'projectFolder', 'lastMessage'];
  return Object.fromEntries(Object.entries(value).filter(([key]) => !excluded.includes(key))
    .map(([key, item]) => [key, modelFacts(item, refs)]));
}

export async function readChatTool(name: string, input: unknown, refs: References, store: Readonly<BotData>,
  traces: () => Promise<BotTrace[]>, now: number) {
  if (!Object.hasOwn(reads, name)) throw new HostError('FORBIDDEN', '这个任务没有这项工具权限。');
  const [_, schema] = reads[name as keyof typeof reads];
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new HostError('BAD_REQUEST', '请指定有效的查询范围。');
  const snapshot = refs.snapshot;
  const targets = parsed.data.targets ?? [];
  const entries = Object.values(refs.entries).flat();
  if (targets.some(target => !entries.some(entry => entry.ref === target))) throw new HostError('NOT_FOUND', '该查询对象当前不可见。');
  const ids = new Set(entries.filter(entry => targets.includes(entry.ref)).map(entry => entry.id));
  const catalogForPin = (pin: string) => refs.catalog.filter(model => model.accounts.some(account => account.accountPin === pin));
  const selected = (...values: Array<string | undefined>) => !ids.size || values.some(value => value && ids.has(value));
  const accounts = allowedQuotas(snapshot).filter(quota => selected(quota.accountPin, quota.providerId, ...catalogForPin(quota.accountPin).map(m => m.id)));
  let result: unknown;
  switch (name) {
    case 'read_quotas':
      result = accounts.slice(0, 14).map(quota => ({ account: quota.displayLabel, provider: quota.providerName,
        windows: businessWindows(quota).slice(0, 12).map(window => ({
          name: window.name, remainingPercent: window.usedPercent === undefined ? undefined : 100 - window.usedPercent, resetsAt: window.resetsAt,
        })) }));
      break;
    case 'read_accounts': {
      const known = accounts.slice(0, 14).map(quota => ({ account: quota.displayLabel, enabled: quota.enabled, signIn: quota.signInStatus,
        checkin: quota.checkin, resets: quota.resets, cooling: snapshot.seatHealth.filter(seat => seat.accountPin === quota.accountPin && seat.state === 'resting')
          .map(({ restUntil, modelId, reason }) => ({ restUntil, modelId, reason })) }));
      const account = accounts.length === 1 ? accounts[0] : undefined;
      const target = account ? accountRef(account, undefined, refs.context?.model) : refs.context;
      result = { accounts: known, alternatives: alternatives(snapshot, refs.catalog, now, target).slice(0, 6)
        .map(({ quota, model, remaining, cooling, coolUntil }) => ({ account: quota.displayLabel, model, remaining, cooling, coolUntil })) };
      break;
    }
    case 'read_usage': {
      const query = usage.safeParse(input);
      const period = query.success ? query.data.period ?? 'today' : 'today';
      const bucket = snapshot.usage[period];
      const restricted = snapshot.allowedProvider;
      const byModel = bucket.byModel.filter(item => (!restricted || item.model.startsWith(`${restricted}/`)) && selected(item.model, item.model.split('/')[0]));
      const byAgent = restricted ? [] : bucket.byAgent.filter(item => selected(item.agent, item.name));
      const whole = !restricted && !targets.length;
      result = { period, scope: whole ? '整机' : '可归属的模型或 Agent 条目，未提供账号级账单',
        total: whole ? { calls: bucket.calls, inputTokens: bucket.inputTokens, cacheReadTokens: bucket.cacheReadTokens,
          costUsd: bucket.costUsd, costComplete: bucket.costComplete === true } : undefined,
        byModel: byModel.slice(0, 18), byAgent: byAgent.slice(0, 18) };
      break;
    }
    case 'read_config':
      result = { providers: snapshot.providers.filter(provider => (!snapshot.allowedProvider || provider.providerId === snapshot.allowedProvider) && selected(provider.providerId)).slice(0, 16),
        agents: snapshot.allowedProvider ? [] : snapshot.agents.filter(agent => selected(agent.id)).slice(0, 12),
        profiles: snapshot.allowedProvider ? [] : snapshot.profiles.filter(profile => selected(profile.name)).slice(0, 12),
        groups: snapshot.allowedProvider ? [] : snapshot.routingGroups.filter(group => selected(group.id)).slice(0, 12)
          .map(group => ({ ...group, members: group.members.slice(0, 12), rules: group.rules.slice(0, 12) })) };
      break;
    case 'read_traces': {
      const recent = (await traces()).filter(trace => trace.source === 'business' && selected(trace.agentId, trace.requestedModel, trace.servedModel, trace.servedProvider));
      result = { diagnosis: traceCard(recent), requests: recent.slice(0, 12).map(trace => ({ time: trace.startedAt, agent: trace.agentName,
        requestedModel: trace.requestedModel, servedModel: trace.servedModel, ttftMs: trace.ttftMs, durationMs: trace.durationMs,
        attemptCount: trace.attempts.length, firstAttempt: trace.attempts[0], status: trace.status, httpStatus: trace.httpStatus })) };
      break;
    }
    case 'read_speed':
      result = targets.length ? targets.map(target => speedCard(store.speeds, refs.projectionScope(target), false).card)
        : speedCard(store.speeds, {}, false).card;
      break;
  }
  return modelFacts({ capturedAt: snapshot.capturedAt, result }, refs);
}

export function visibleReply(text: string, refs: References, limit = 4000): string {
  return replySafeText(text, limit).replace(/\b[apgfrm][1-9][0-9]{0,5}\b/gi, value => {
    const entry = Object.values(refs.entries).flat().find(item => item.ref === value.toLowerCase());
    return entry ? modelSafeText(entry.label, 80) : value;
  }).slice(0, limit);
}
