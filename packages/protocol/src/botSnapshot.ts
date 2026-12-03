import type { BotAccountRef, BotCard, BotPreset, BotQuickAction } from './bot';
import { randomId } from './crypto';
import type { RandomBytes } from './crypto';
import type { MagpieStateSnapshot } from './state';

type Snapshot = MagpieStateSnapshot;
type Quota = Snapshot['quotas'][number];
type Insight = Extract<BotCard, { cardType: 'insight' }>;
const label = (value: string) => value.slice(0, 150);
const value = (text: string) => text.slice(0, 500);
const empty = (label: string, value: string) => [{ label, value }];

export const botPercent = (number: number) => `${Math.round(number * 10) / 10}%`;
export const isBotSnapshotPreset = (preset: BotPreset | undefined): preset is 'quotas' | 'config' =>
  preset === 'quotas' || preset === 'config';

export const beijingTime = (ms: number) => new Date(ms + 8 * 60 * 60_000).toISOString();
export const timeLabel = (iso: string) => `${beijingTime(Date.parse(iso)).slice(0, 16).replace('T', ' ')}（北京时间）`;
export const accountRef = (quota: Quota, window?: string, model?: string): BotAccountRef => ({
  accountPin: quota.accountPin, providerId: quota.providerId, displayLabel: quota.displayLabel.slice(0, 100), window, model,
});
export const businessWindows = (quota: Quota) => quota.windows.filter(window => window.name && window.aside !== true);
export const allowedQuotas = (snapshot: Snapshot) => snapshot.quotas.filter(q => !snapshot.allowedProvider || q.providerId === snapshot.allowedProvider);
export const quotaLink = (target: BotAccountRef, random?: RandomBytes): BotQuickAction => ({
  id: randomId(random), kind: 'navigate', to: 'quotas', label: `查看${target.displayLabel}额度`, accountPin: target.accountPin,
});

export function windowText(window: Quota['windows'][number]) {
  const quota = window.usedPercent === undefined ? window.displayText || '余量未知' : `剩余 ${botPercent(100 - window.usedPercent)}`;
  return value(`${quota}${window.resetsAt ? ` · ${timeLabel(window.resetsAt)}重置` : ''}`);
}
export function quotaRows(quota: Quota) {
  const windows = businessWindows(quota);
  return windows.length ? windows.slice(0, 14).map(window => ({
    label: label(window.name), value: windowText(window), percent: window.usedPercent,
  })) : empty('额度', '尚无窗口读数');
}

export function quotaCard(snapshot: Snapshot, scope: { providerId?: string; accountPin?: string } = {}, random?: RandomBytes): Insight {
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
      subtext: `${item.calls} 次调用 · ${item.inputTokens ? `缓存命中 ${botPercent(item.cacheReadTokens / item.inputTokens * 100)}` : '暂无输入 Token'}`,
    })) });
  }
  return { cardType: 'insight', topic: 'quota', title: `额度 · ${timeLabel(snapshot.capturedAt)}`, sections,
    actions: quotas.length === 1 ? [quotaLink(accountRef(quotas[0]!), random)] : undefined };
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
