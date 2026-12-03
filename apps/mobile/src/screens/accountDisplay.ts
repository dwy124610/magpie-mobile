export interface AccountIdentityInput {
  displayLabel: string;
  accountPin?: string;
  accountHint?: string;
  kind?: 'account' | 'key';
  planName?: string;
  providerName?: string;
}

export interface FormattedAccountIdentity {
  primary: string;
  secondary?: string;
  kindLabel: string;
  planBadge?: string;
  hasCustomAlias: boolean;
  renameInitialDraft: string;
}

export function isNumberedAccountLabel(label: string) {
  return /^(?:账号|账户|account|API Key)\s*\d+$/i.test(label.trim());
}

export function formatAccountIdentity(account: AccountIdentityInput): FormattedAccountIdentity {
  const display = account.displayLabel.trim();
  const hint = account.accountHint?.trim() || '';
  const kindLabel = account.kind === 'key' ? 'API Key' : '订阅账号';
  const planBadge = account.planName && account.planName !== account.providerName ? account.planName : undefined;
  const fallback = isNumberedAccountLabel(display) || /^(?:身份未提供|API Key) · [\w-]{8}$/.test(display);
  const hasCustomAlias = Boolean(display) && !fallback && (!hint || display.toLowerCase() !== hint.toLowerCase());
  const unavailable = `${account.kind === 'key' ? 'API Key' : '身份未提供'}${account.accountPin ? ` · ${account.accountPin.slice(0, 8)}` : ''}`;
  const primary = hasCustomAlias ? display : hint || (fallback ? unavailable : display) || unavailable;
  const secondary = hasCustomAlias && hint ? hint : undefined;
  return {
    primary,
    secondary,
    kindLabel,
    planBadge,
    hasCustomAlias,
    renameInitialDraft: hasCustomAlias ? display : '',
  };
}

export interface StrategyMeta {
  id: string;
  title: string;
  shortTitle: string;
  description: string;
}

const STRATEGIES: Record<string, Omit<StrategyMeta, 'id'>> = {
  smart: { title: '智能均衡 (smart)', shortTitle: '智能均衡', description: '综合健康度、配额与延迟自动挑选最佳席位' },
  order: { title: '顺序优先 (order)', shortTitle: '顺序优先', description: '固定按排位优先使用前面的账号，故障时顺延' },
  rotate: { title: '轮流均摊 (rotate)', shortTitle: '轮流均摊', description: '按顺序均匀轮询所有可用账号' },
  usage: { title: '低用量优先 (usage)', shortTitle: '低用量优先', description: '优先分配给已用额度比例最低的账号' },
  pace: { title: '节奏平滑 (pace)', shortTitle: '节奏平滑', description: '结合重置周期平滑分配消耗，防止提前耗尽' },
  weight: { title: '按权重分配 (weight)', shortTitle: '按权重分配', description: '按每个账号设置的权重比例分配流量' },
  fast: { title: '低延迟优先 (fast)', shortTitle: '低延迟优先', description: '优先选择近期响应更快的账号' },
  drain: { title: '单号耗尽再切 (drain)', shortTitle: '单号耗尽', description: '集中消耗当前主力账号后再切下一个' },
  'pace-drain': { title: '临期优先耗尽 (pace-drain)', shortTitle: '临期优先', description: '优先用完即将重置的周期额度' },
  free: { title: '免费优先 (free)', shortTitle: '免费优先', description: '优先走免费或零单价模型' },
  cheap: { title: '省钱优先 (cheap)', shortTitle: '省钱优先', description: '按单价从低到高选择可用模型' },
  expiring: { title: '临期优先 (expiring)', shortTitle: '临期优先', description: '优先消耗即将到期的额度' },
  'free-cheap': { title: '免费/低价优先', shortTitle: '免费/低价', description: '优先免费额度，其次低价模型' },
  fit: { title: '上下文匹配 (fit)', shortTitle: '上下文匹配', description: '按当前请求上下文大小匹配最合适模型' },
  manual: { title: '手动指定 (manual)', shortTitle: '手动指定', description: '严格遵循手动选择的成员顺序' },
};

export function strategyMeta(strategy?: string): StrategyMeta {
  const id = (strategy || '').trim();
  if (!id) return { id: '', title: '未设置策略', shortTitle: '未设置', description: '使用 Magpie 默认路由策略' };
  const found = STRATEGIES[id];
  if (found) return { id, ...found };
  return { id, title: id, shortTitle: id, description: '自定义路由/号池策略' };
}

export function shortModelName(model?: string): string {
  if (!model) return '';
  const slash = model.indexOf('/');
  return slash >= 0 ? model.slice(slash + 1) : model;
}

export function modelProviderPrefix(model?: string): string {
  if (!model) return '';
  const slash = model.indexOf('/');
  return slash > 0 ? model.slice(0, slash) : '';
}

export function relativeTimeLabel(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 10) return '刚刚';
  if (diffSec < 60) return `${diffSec}秒前`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}小时前`;
  const day = Math.floor(hour / 24);
  return `${day}天前`;
}

export function shortProjectPath(value?: string): string {
  if (!value || value.includes('://') || /[\r\n\t]/.test(value)) return '';
  return value.split(/[\\/]+/)
    .filter(part => part && part !== '.' && part !== '..' && part !== '~' && !/^[a-z]:$/i.test(part))
    .slice(-2).join('/');
}
