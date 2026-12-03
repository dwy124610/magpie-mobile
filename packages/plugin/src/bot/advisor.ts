import { randomId } from '@magpie-mobile/protocol';
import type { BotAccountRef, BotCard, BotConfig, BotModel, BotPreset, BotSpeedItem, LiveRouteTraceItem } from '@magpie-mobile/protocol';
import { accountRef, allowedQuotas, businessWindows, CardActions, inspect, quotaLink, timeLabel } from './monitor';
import type { BotData } from './store';
import type { BotCapabilities, BoundAction, ModelCatalog, Quota, Snapshot, SpeedScope } from './types';

type Insight = Extract<BotCard, { cardType: 'insight' }>;
type Advice = Extract<BotCard, { cardType: 'advice' }>;
type Speed = Extract<BotCard, { cardType: 'speed_rank' }>;
type Projection = { card: BotCard; bindings?: BoundAction[] };
type SpeedSample = BotData['speeds'][number];
type Candidate = { quota: Quota; model: string; windows: Quota['windows']; remaining?: number; coolUntil?: string; cooling: boolean };
const label = (value: string) => value.slice(0, 150);
const value = (text: string) => text.slice(0, 500);
const pct = (number: number) => `${Math.round(number * 10) / 10}%`;
const empty = (label: string, value: string) => [{ label, value }];

export function normalizeSeatModel(modelId: string, providerId: string): string {
  return modelId.startsWith(`${providerId}/`) ? modelId : `${providerId}/${modelId}`;
}

export function coolingSeats(snapshot: Snapshot, quota: Quota, model: string, now: number) {
  return snapshot.seatHealth.filter(seat => seat.accountPin === quota.accountPin && seat.state === 'resting' &&
    (!seat.modelId || normalizeSeatModel(seat.modelId, quota.providerId) === model) &&
    (!seat.restUntil || Date.parse(seat.restUntil) > now));
}

function filterCatalog(snapshot: Snapshot, catalog: ModelCatalog, now: number, allowCooling: boolean): BotModel[] {
  const quotas = new Map(allowedQuotas(snapshot).filter(q => q.enabled && q.signInStatus === 'ok').map(quota => [quota.accountPin, quota]));
  return catalog.flatMap(model => {
    const accounts = model.accounts.filter(account => {
      const quota = quotas.get(account.accountPin);
      if (!quota || !model.id.startsWith(`${quota.providerId}/`)) return false;
      return allowCooling || !coolingSeats(snapshot, quota, model.id, now).length;
    });
    return accounts.length ? [{ ...model, accounts }] : [];
  });
}

export const selectableModels = (snapshot: Snapshot, catalog: ModelCatalog, now: number): BotModel[] =>
  filterCatalog(snapshot, catalog, now, false);

export function alternatives(snapshot: Snapshot, catalog: ModelCatalog, now: number, scope: SpeedScope = {}): Candidate[] {
  const quotas = allowedQuotas(snapshot);
  const available = filterCatalog(snapshot, catalog, now, true);
  const selected = scope.accountPin ? quotas.find(q => q.accountPin === scope.accountPin) : undefined;
  const provider = scope.providerId ?? selected?.providerId;
  const sameModel = scope.model ? [scope.model] : selected
    ? catalog.filter(model => model.accounts.some(seat => seat.accountPin === selected.accountPin)).map(model => model.id)
    : undefined;
  const selectedModels = available.filter(model => (!provider || model.id.startsWith(`${provider}/`)) && (!sameModel || sameModel.includes(model.id)));
  const entries = new Map<string, Candidate>();
  for (const model of selectedModels) for (const seat of model.accounts) {
    if (scope.accountPin === seat.accountPin) continue;
    const quota = quotas.find(q => q.accountPin === seat.accountPin)!;
    const windows = businessWindows(quota).filter(window => !window.resetsAt || Date.parse(window.resetsAt) > now);
    const known = windows.flatMap(w => w.usedPercent === undefined ? [] : [100 - w.usedPercent]);
    const resting = coolingSeats(snapshot, quota, model.id, now);
    const coolUntil = resting.every(seat => seat.restUntil) ? resting.map(seat => seat.restUntil!).sort().at(-1) : undefined;
    const old = entries.get(quota.accountPin);
    if (!old || (old.cooling && !resting.length)) entries.set(quota.accountPin, {
      quota, model: model.id, windows, remaining: known.length ? Math.min(...known) : undefined,
      cooling: resting.length > 0, coolUntil,
    });
  }
  return [...entries.values()].sort((a, b) => Number(a.cooling) - Number(b.cooling) ||
    (b.remaining ?? -1) - (a.remaining ?? -1) || a.quota.displayLabel.localeCompare(b.quota.displayLabel));
}

function windowText(window: Quota['windows'][number]) {
  const quota = window.usedPercent === undefined ? window.displayText || '余量未知' : `剩余 ${pct(100 - window.usedPercent)}`;
  return value(`${quota}${window.resetsAt ? ` · ${timeLabel(window.resetsAt)}重置` : ''}`);
}
function quotaRows(quota: Quota) {
  const windows = businessWindows(quota);
  return windows.length ? windows.slice(0, 14).map(window => ({
    label: label(window.name), value: windowText(window), percent: window.usedPercent,
  })) : empty('额度', '尚无窗口读数');
}

export function availableCard(snapshot: Snapshot, catalog: ModelCatalog, now: number, target?: BotAccountRef, scope: SpeedScope = {}): Projection {
  const candidates = alternatives(snapshot, catalog, now, target ?? scope);
  const recommended = candidates.find(candidate => !candidate.cooling && (candidate.remaining ?? 0) > 0);
  const sections: Insight['sections'] = candidates.slice(0, 8).map(candidate => {
    const status = candidate.cooling ? candidate.coolUntil ? `冷却至 ${timeLabel(candidate.coolUntil)}` : '正在冷却，恢复时间未知'
      : candidate.remaining === undefined ? '已启用，余量未知' : candidate.remaining > 0 ? '可用' : '已知窗口耗尽';
    return { heading: label(candidate.quota.displayLabel), rows: [
      { label: '可用性', value: status, subtext: candidate.model },
      ...quotaRows(candidate.quota),
    ] };
  });
  if (!sections.length) sections.push({ heading: '可用账号', rows: empty('同一范围', '当前没有可核实的其他账号') });
  return { card: { cardType: 'insight', topic: 'quota',
    title: recommended ? `${label(recommended.quota.displayLabel).slice(0, 120)}还有额度` : '当前可用账号',
    sections, actions: recommended ? [quotaLink(accountRef(recommended.quota))] : [],
  } };
}

export function quotaCard(snapshot: Snapshot, scope: SpeedScope = {}): Insight {
  const restricted = !!snapshot.allowedProvider;
  const quotas = allowedQuotas(snapshot).filter(q => (!scope.providerId || q.providerId === scope.providerId) &&
    (!scope.accountPin || q.accountPin === scope.accountPin));
  const sections: Insight['sections'] = quotas.slice(0, 10).map(quota => ({
    heading: label(quota.displayLabel), rows: [
      { label: '状态', value: !quota.enabled ? '已停用' : quota.signInStatus === 'expired' ? '登录已过期' : quota.providerName.slice(0, 500) },
      ...quotaRows(quota),
    ],
  }));
  if (!quotas.length) sections.push({ heading: '账号额度', rows: empty('窗口', '暂无可读取的额度') });
  if (quotas.length > 10) sections.push({ heading: '其他账号', rows: empty('更多额度', '可在额度页查看其余账号') });
  if (!restricted) {
    const periods = [['今日', snapshot.usage.today], ['近 7 天', snapshot.usage['7d']], ['近 30 天', snapshot.usage['30d']]] as const;
    sections.push({ heading: '整机账单', rows: periods.map(([period, item]) => ({
      label: period,
      value: item.costComplete === true ? `$${item.costUsd.toFixed(2)}` : '未计价',
      subtext: `${item.calls} 次调用 · ${item.inputTokens ? `缓存命中 ${pct(item.cacheReadTokens / item.inputTokens * 100)}` : '暂无输入 Token'}`,
    })) });
  }
  return { cardType: 'insight', topic: 'quota', title: `额度 · ${timeLabel(snapshot.capturedAt)}`, sections,
    actions: quotas.length === 1 ? [quotaLink(accountRef(quotas[0]!))] : undefined };
}

export function configCard(snapshot: Snapshot): Insight {
  const restricted = !!snapshot.allowedProvider;
  const providers = snapshot.providers.filter(p => !restricted || p.providerId === snapshot.allowedProvider);
  const sections: Insight['sections'] = [{
    heading: '供应商号池', rows: providers.slice(0, 20).map(p => ({
      label: label(p.providerName),
      value: value(`${p.poolStrategy} · ${p.accountCount} 个账号`),
      subtext: `429 冷却${p.limitRestOff ? '关闭' : '开启'} · 5xx 冷却${p.restCapOff ? '关闭' : '开启'}`,
    })),
  }];
  if (!restricted) {
    sections.push({ heading: 'Agent 模型', rows: snapshot.agents.filter(agent => agent.installed || agent.connected).slice(0, 12).flatMap(agent => [
      { label: label(agent.name), value: value(agent.currentModel || '未选择'),
        subtext: `推理 ${agent.effort || '默认'} · Fast ${agent.serviceTier === 'off' ? '关闭' : '开启'}` },
      ...agent.extraSlots.slice(0, 4).map(slot => ({ label: label(slot.label), value: value(slot.currentModel || '未选择'),
        subtext: `推理 ${slot.effort || '默认'}` })),
    ]).slice(0, 30) });
    sections.push({ heading: 'Profile 与会话', rows: [
      { label: '活动 Profile', value: value(snapshot.profiles.find(p => p.active)?.name || '默认配置') },
      { label: '最近活跃会话', value: String(snapshot.recentSessions.filter(s => s.activeState === 'running').length) },
    ] });
    sections.push({ heading: '路由组', rows: snapshot.routingGroups.slice(0, 10).flatMap(g => [
      { label: label(g.name), value: value(g.strategy), subtext: `${g.members.filter(member => member.enabled).length} 个启用成员` },
      ...g.rules.slice(0, 4).map(rule => ({ label: label(rule.targetModel), value: rule.enabled ? '启用' : '停用',
        subtext: value([rule.intent, rule.agentId, rule.hasImage === true ? '包含图片' : rule.hasImage === false ? '无图片' : '',
          rule.minContextTokens === undefined ? '' : `至少 ${rule.minContextTokens} Token`, rule.reasoning].filter(Boolean).join(' · ')) })),
    ]).slice(0, 30) });
  }
  for (const section of sections) if (!section.rows.length) section.rows = empty('当前状态', '暂无记录');
  return { cardType: 'insight', topic: 'config', title: '当前配置', sections };
}

export function speedTargets(snapshot: Snapshot, models: ModelCatalog, scope: SpeedScope): Array<{ quota: Quota; model: string }> {
  const quotas = allowedQuotas(snapshot).filter(q => q.enabled && q.signInStatus === 'ok' &&
    (!scope.providerId || q.providerId === scope.providerId) && (!scope.accountPin || q.accountPin === scope.accountPin));
  const eligible = models.filter(model => !scope.model || scope.model === model.id);
  const matching = new Map(eligible.map(model => [model.id, new Set(model.accounts.map(a => a.accountPin))]));
  const sizes = new Map(eligible.map(model => [model.id, quotas.filter(q => matching.get(model.id)?.has(q.accountPin)).length]));
  eligible.sort((a, b) => (sizes.get(b.id) ?? 0) - (sizes.get(a.id) ?? 0));
  return quotas.flatMap(quota => {
    const model = eligible.find(model => matching.get(model.id)?.has(quota.accountPin));
    return model ? [{ quota, model: model.id }] : [];
  });
}

function rank(items: BotSpeedItem[]): BotSpeedItem[] {
  const groups = new Map<string, Extract<BotSpeedItem, { ok: true }>[]>();
  for (const item of items) if (item.ok) {
    const group = groups.get(item.model) ?? [];
    group.push(item);
    groups.set(item.model, group);
  }
  const result = [...groups.values()].flatMap(group => group.sort((a, b) => a.latencyMs - b.latencyMs)
    .map((item, i) => ({ ...item, fastest: group.length > 1 && i === 0 })));
  return [...result, ...items.filter(item => !item.ok)].slice(0, 40);
}
const inScope = (item: BotSpeedItem, scope: SpeedScope) => (!scope.accountPin || item.accountPin === scope.accountPin) &&
  (!scope.providerId || item.model.startsWith(`${scope.providerId}/`)) && (!scope.model || item.model === scope.model);

export function speedCard(samples: readonly SpeedSample[], scope: SpeedScope = {}, canProbe = true, live?: SpeedSample): Projection {
  const latest = live ?? [...samples].reverse().find(sample => sample.items.some(item => inScope(item, scope)));
  const items = latest ? rank(latest.items.filter(item => inScope(item, scope))) : [];
  const actions = new CardActions();
  if (canProbe) actions.bind(items.length ? '重新测速' : '开始测速', { kind: 'speed', scope });
  const card: Speed = { cardType: 'speed_rank', title: items.length === 1 ? '单号测速' : '测速排行', testedAt: latest?.at, items, actions: actions.buttons };
  return { card, bindings: actions.bindings };
}

function healthCard(snapshot: Snapshot, catalog: ModelCatalog, rules: BotConfig['rules'], capabilities: BotCapabilities,
  samples: readonly SpeedSample[], now: number): Projection {
  const signals = inspect(snapshot, { ...rules, cooldownAlert: true, quotaLowAlert: true, resetWasteAlert: true, expiryAlert: true, checkinAlert: true },
    capabilities, now).sort((a, b) => b.level - a.level);
  const bindings: BoundAction[] = [];
  const items: Advice['items'] = signals.slice(0, 8).map(signal => {
    const actions = signal.card.actions;
    const choice = actions.find(action => action.kind === 'rpc' && action.tone !== 'danger');
    const safeAction = choice ?? actions.find(action => action.kind === 'navigate') ?? actions.find(action => action.kind === 'prompt');
    const binding = signal.bindings.find(item => item.id === choice?.id);
    if (binding) bindings.push(binding);
    return { id: randomId(), category: signal.level > 0 ? 'stop_loss' : 'save_quota', problem: signal.card.title,
      suggestion: signal.card.summary, benefit: signal.card.metrics?.[0]?.value || '', applyAction: safeAction };
  });
  if (!snapshot.allowedProvider) {
    const agent = snapshot.agents.find(agent => agent.installed && agent.extraSlots.some(slot => slot.currentModel === 'same' || slot.currentModel === agent.currentModel));
    if (agent) items.push({ id: randomId(), category: 'save_quota', problem: `${agent.name.slice(0, 120)}副槽与主槽共用模型`,
      suggestion: '可在 Agent 设置中为轻量任务选择副槽模型。', benefit: '按任务区分模型用量。' });
  }
  const byModel = samples.at(-1)?.items.filter((item): item is Extract<BotSpeedItem, { ok: true }> => item.ok) ?? [];
  const slower = byModel.find(item => byModel.some(other => other.model === item.model && item.latencyMs >= Math.max(1_000, other.latencyMs * 2)));
  if (slower) items.push({ id: randomId(), category: 'speed_up', problem: `${slower.displayLabel}近期测速较慢`,
    suggestion: `同一模型的这次测速为 ${slower.latencyMs} 毫秒。`, benefit: '可重新测速确认现时差异。' });
  const firstProblem = signals.find(signal => signal.context && signal.level > 0);
  const recommended = alternatives(snapshot, catalog, now, firstProblem?.context).find(c => !c.cooling && (c.remaining ?? 0) > 0);
  if (recommended && firstProblem) {
    const window = recommended.windows.find(w => w.usedPercent !== undefined && 100 - w.usedPercent === recommended.remaining);
    items.unshift({ id: randomId(), category: 'stop_loss', problem: `${recommended.quota.displayLabel.slice(0, 120)}可接替当前账号`,
      suggestion: window ? `${window.name.slice(0, 100)}${windowText(window)}` : '有已知可用额度。',
      benefit: `支持 ${recommended.model}`, applyAction: quotaLink(accountRef(recommended.quota)) });
  }
  return { card: { cardType: 'advice', title: '体检建议', scoreSummary: items.length ? `有 ${items.length} 项可关注` : '当前没有需要处理的事项。', items }, bindings };
}

export function advise(preset: BotPreset, snapshot: Snapshot, catalog: ModelCatalog, store: Readonly<BotData>,
  capabilities: BotCapabilities, now: number, scope: SpeedScope = {}): Projection {
  switch (preset) {
    case 'health': return healthCard(snapshot, catalog, store.config.rules, capabilities, store.speeds, now);
    case 'quotas': return { card: quotaCard(snapshot, scope) };
    case 'config': return { card: configCard(snapshot) };
    case 'speed': return speedCard(store.speeds, scope, !snapshot.allowedProvider && speedTargets(snapshot, catalog, scope).length > 0);
  }
}

export type BotTrace = LiveRouteTraceItem & { source?: 'business' | 'bot' };
export function traceCard(traces: readonly BotTrace[]): Insight {
  const business = traces.filter(trace => trace.source === 'business');
  const failures = business.filter(trace => trace.status === 'error' || trace.attempts.some(attempt =>
    typeof attempt.status === 'number' && attempt.status >= 400));
  const items = (failures.length ? failures : business).slice(0, 20);
  return { cardType: 'insight', topic: 'trace_diagnosis', title: '最近业务请求', sections: [{
    heading: '已能识别来源的请求', rows: items.length ? items.map(trace => {
      const first = trace.attempts[0];
      const failed = first && typeof first.status === 'number' && first.status >= 400;
      const ctx = trace.contextWindow;
      return { label: label(trace.requestedModel),
        value: failed ? `首跳 HTTP ${first.status}${first.reason ? `（${first.reason}）` : ''}，${trace.attempts.length} 次尝试`
          : trace.httpStatus === undefined ? '结果未知' : `HTTP ${trace.httpStatus}`,
        subtext: [failed && first.ms !== undefined ? `首跳 ${first.ms} ms` : '',
          trace.ttftMs === undefined ? '' : `首 Token ${trace.ttftMs} ms`,
          trace.durationMs === undefined ? '' : `总耗时 ${trace.durationMs} ms`,
          ctx?.limitTokens ? `上下文 ${pct(ctx.usedTokens / ctx.limitTokens * 100)}` : '',
        ].filter(Boolean).join(' · ') || '暂无耗时记录',
      };
    }) : empty('原因未知', '宿主没有可确认来源的业务请求，无法归因。'),
  }] };
}
