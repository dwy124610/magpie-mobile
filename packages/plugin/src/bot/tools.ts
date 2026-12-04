import { z } from 'zod';
import { accountRef, actionSchemas, allowedQuotas, botPresetSchema } from '@magpie-mobile/protocol';
import type { BotAccountRef, BotCard, BotPreset } from '@magpie-mobile/protocol';
import { isMaskedKey, text as safeText } from '../host/collectSafe';
import { CardActions } from './monitor';
import type { BotWrite, BoundAction, ModelCatalog, Snapshot, SpeedScope } from './types';

type Entry = { ref: string; id: string; label: string; provider?: string };
type Kind = 'accounts' | 'providers' | 'agents' | 'groups' | 'profiles' | 'models';
const normal = (value: string) => value.normalize('NFKC').toLowerCase().trim();
const noWrite = /(?:不要|别(?:给|把|停|开|关|改|删|用|签|换)|如果|假设|如何|怎么|是否|建议|为什么|会不会|能否|[?？]|\b(?:what|how|why|whether|should|don't|if)\b|吗[。！!]?\s*$|^\s*(?:请\s*)?(?:查看|查询|总结|列出|比较|检查|说明|告诉我|解释|show\b|check\b|list\b))/iu;
const enable = /开启|启用|打开|恢复|\benable\b|\bturn on\b/i;
const disable = /停用|关闭|禁用|\bdisable\b|\bturn off\b/i;
export const explicitSpeed = (ask: string) => !noWrite.test(ask) && /现在(?:就)?测|实测|立即测速|马上(?:测|测速)|测一下|开始测速|重新测速|\b(?:benchmark now|test now)\b/i.test(ask);
export const explicitRefresh = (ask: string) => !noWrite.test(ask) && /(?:刷新|更新).{0,12}(?:额度|配额)|\brefresh (?:the )?quota\b/i.test(ask);

export function replySafeText(value: string, max = 4000): string {
  return value
    .replace(/(?:access.?token|api.?key|password|secret|口令|密钥)\s*[:=：]\s*["']?[^\s"',;，。]+/giu, '[凭据已省略]')
    .replace(/\bbearer\s+[A-Za-z0-9_.-]+/gi, '[凭据已省略]')
    .replace(/\b(?:sk[-_]|gh[pousr]_|xox[baprs]-|AIza|eyJ|AKIA)[A-Za-z0-9_.-]+\b/g, '[凭据已省略]')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, '[邮箱已省略]')
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g, '[长标识已省略]')
    .slice(0, max);
}

export function modelSafeText(value: string, max = 1600): string {
  return replySafeText(value.replace(/```[\s\S]*?(?:```|$)/g, '[代码已省略]'), max);
}
const alias = (label: string) => !isMaskedKey(label) && modelSafeText(label) === label ? safeText(label, 80) : undefined;

function entries(prefix: string, values: Array<Omit<Entry, 'ref'>>): Entry[] {
  return values.map((entry, index) => ({ ...entry, ref: `${prefix}${index + 1}` }));
}
function literalIncludes(ask: string, name: string): boolean {
  const value = normal(name);
  if (!value) return false;
  if (/^[a-z0-9_.+-]+$/i.test(value)) {
    const escaped = value.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9_.-])${escaped}(?=$|[^a-z0-9_.-])`, 'i').test(normal(ask));
  }
  return normal(ask).includes(value);
}

export class References {
  readonly entries: Record<Kind, Entry[]>;
  constructor(readonly snapshot: Snapshot, readonly catalog: ModelCatalog, readonly context?: BotAccountRef) {
    const restricted = !!snapshot.allowedProvider;
    this.entries = {
      accounts: entries('a', allowedQuotas(snapshot).map(q => ({ id: q.accountPin, label: q.displayLabel, provider: q.providerId }))),
      providers: entries('p', snapshot.providers.filter(p => !restricted || snapshot.allowedProvider === p.providerId)
        .map(p => ({ id: p.providerId, label: p.providerName }))),
      agents: entries('g', restricted ? [] : snapshot.agents.filter(agent => agent.installed).map(a => ({ id: a.id, label: a.name }))),
      groups: entries('r', restricted ? [] : snapshot.routingGroups.map(g => ({ id: g.id, label: g.name }))),
      profiles: entries('f', restricted ? [] : snapshot.profiles.map(p => ({ id: p.name, label: p.name }))),
      models: entries('m', catalog.filter(model => !restricted || model.id.startsWith(`${snapshot.allowedProvider}/`))
        .map(m => ({ id: m.id, label: m.id.split('/').slice(1).join('/'), provider: m.id.split('/')[0] }))),
    };
  }

  forModel(ask: string) {
    const mention = (entry: Entry) => literalIncludes(ask, entry.label) || entry.id === this.context?.accountPin;
    return Object.fromEntries(Object.entries(this.entries).map(([kind, list]) => [kind, [...list].sort((a, b) => Number(mention(b)) - Number(mention(a)))
      .slice(0, 45).map(entry => ({ ref: entry.ref, name: alias(entry.label), provider: entry.provider ? alias(entry.provider) : undefined }))]));
  }

  userText(ask: string): string {
    let value = ask;
    for (const entry of [...this.entries.accounts, ...this.entries.profiles, ...this.entries.groups].sort((a, b) => b.label.length - a.label.length)) {
      if (!entry.label || !value.includes(entry.label)) continue;
      const candidates = [...this.entries.accounts, ...this.entries.profiles, ...this.entries.groups]
        .filter(item => item.label === entry.label).map(item => item.ref);
      value = value.split(entry.label).join(candidates.join(' 或 '));
    }
    return modelSafeText(value);
  }

  projectionScope(target?: string): SpeedScope {
    const a = this.entries.accounts.find(entry => entry.ref === target);
    const p = this.entries.providers.find(entry => entry.ref === target);
    const m = this.entries.models.find(entry => entry.ref === target);
    if (target && !a && !p && !m) throw new Error('未知引用');
    return a ? { accountPin: a.id, providerId: a.provider } : p ? { providerId: p.id } : m ? { model: m.id, providerId: m.provider }
      : this.context ? { accountPin: this.context.accountPin, providerId: this.context.providerId, model: this.context.model } : {};
  }

  requestedScope(ask: string): { scope?: SpeedScope; ambiguity?: Entry[] } {
    const account = this.named('accounts', ask);
    if (account.length > 1) return { ambiguity: account };
    if (account[0]) return { scope: this.projectionScope(account[0].ref) };
    const provider = this.named('providers', ask);
    const model = this.named('models', ask);
    if (provider.length > 1 || model.length > 1) return { ambiguity: provider.length > 1 ? provider : model };
    if (model[0]) return { scope: this.projectionScope(model[0].ref) };
    if (provider[0]) return { scope: this.projectionScope(provider[0].ref) };
    return { scope: /所有|全号|全部|\ball\b/i.test(ask) ? {} : this.projectionScope() };
  }

  named(kind: Kind, ask: string): Entry[] {
    const matched = this.entries[kind].filter(entry => normal(ask) === normal(entry.ref) || literalIncludes(ask, entry.label) ||
      (kind !== 'accounts' && literalIncludes(ask, entry.id)));
    if (matched.length > 1 && (kind === 'accounts' || kind === 'models')) {
      const providers = this.entries.providers.filter(entry => literalIncludes(ask, entry.label) || literalIncludes(ask, entry.id));
      const narrowed = matched.filter(entry => providers.some(p => p.id === entry.provider));
      if (narrowed.length) return narrowed;
      return matched.filter(entry => !matched.some(other => other !== entry && other.label !== entry.label && other.label.includes(entry.label)));
    }
    return matched.filter(entry => !matched.some(other => other !== entry && other.label !== entry.label && other.label.includes(entry.label)));
  }

  mentioned(kind: Kind, ask: string, proposed?: string): Entry[] {
    const named = this.named(kind, ask);
    if (named.length) return named;
    const current = this.context;
    if (current && /这个号|该账号|当前账号|此账号|当前供应商|\bthis account\b/i.test(ask)) {
      return this.entries[kind].filter(entry => kind === 'accounts' ? entry.id === current.accountPin :
        kind === 'providers' && entry.id === current.providerId);
    }
    return this.entries[kind].filter(entry => entry.ref === proposed && literalIncludes(ask, entry.ref));
  }
}

const changes = [
  'account_enabled', 'account_alias', 'unrest', 'auto_reset', 'spend_reset', 'checkin', 'pool_strategy', 'pool_weight', 'pool_429', 'pool_5xx',
  'agent_model', 'agent_effort', 'agent_fast', 'profile_apply', 'profile_delete', 'group_template', 'group_strategy', 'group_rule', 'group_delete',
] as const;
export const changeSchema = z.strictObject({
  change: z.enum(changes), target: z.string().max(12).optional(), value: z.string().max(256).optional(),
  slot: z.string().max(80).optional(), rule: z.number().int().min(1).max(100).optional(),
});
type Change = z.infer<typeof changeSchema>;
type Choice = { label: string; action: BotWrite };
export type Intent = { kind: 'write'; action: BotWrite } | { kind: 'question'; text: string; choices?: Choice[] };
const denied = (message = '请明确说出要修改的目标和具体动作。'): Intent => ({ kind: 'question', text: message });
const chosen = (action: BotWrite): Intent => ({ kind: 'write', action });
const operation: Record<Change['change'], RegExp> = {
  account_enabled: /停用|启用|禁用|开启|关闭|\benable\b|\bdisable\b/i,
  account_alias: /(?:修改|改|设为|设置|换|\brename\b).{0,12}(?:备注|别名)|(?:备注|别名).{0,12}(?:修改|改|设为|设置|换)|\brename\b/i,
  unrest: /解除.{0,20}冷却|解冷却|\bunrest\b/i,
  auto_reset: /自动.{0,4}(?:用卡|重置)|\bauto reset\b/i,
  spend_reset: /(?:使用|用|消耗).{0,10}重置卡|\bspend(?: a)? reset\b/i,
  checkin: /签到|\bcheck[ -]?in\b/i,
  pool_strategy: /策略|临期优先|\bstrategy\b/i,
  pool_weight: /权重|\bweight\b/i,
  pool_429: /429.{0,8}(?:冷却|限流)|(?:冷却|限流).{0,8}429/i,
  pool_5xx: /5xx.{0,8}冷却|冷却.{0,8}5xx/i,
  agent_model: /模型|主槽|副槽|子代理|\bmodel\b/i,
  agent_effort: /推理档位|推理强度|\beffort\b/i,
  agent_fast: /\bfast\b|加速/i,
  profile_apply: /(?:应用|切换|使用|\bapply\b|\bswitch\b).{0,12}(?:预设|profile)|(?:预设|profile).{0,12}(?:应用|切换|使用)/i,
  profile_delete: /删除|移除|\bdelete\b/i,
  group_template: /创建|新建|套用|\bcreate\b|\btemplate\b/i,
  group_strategy: /策略|稳健|\b(?:strategy|steady|smart|thrifty)\b/i,
  group_rule: /规则|\brule\b/i,
  group_delete: /删除|移除|\bdelete\b/i,
};
const changeVerb = /改|选|设|换|切|恢复|调整|应用|删除|启用|开启|停用|关闭|新建|创建|\b(?:set|switch|change|restore|enable|disable|delete|apply|create)\b/i;
const bool = (ask: string, value: string) => {
  const on = enable.test(ask);
  const off = disable.test(ask);
  return on === off || value !== String(on) ? undefined : on;
};
const askedValue = (ask: string, value: string) => value && literalIncludes(ask, value);
const targetLabel = (entry: Entry, snapshot: Snapshot) => {
  const account = snapshot.quotas.find(q => q.accountPin === entry.id);
  const hint = account?.accountHint && account.accountHint !== entry.label ? account.accountHint.slice(0, 28) : entry.ref.toUpperCase();
  return `${entry.label.slice(0, 90)} · ${entry.provider ?? '本机'} · ${hint}`;
};

export function planChange(input: unknown, ask: string, refs: References): Intent {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success || noWrite.test(ask) || !operation[parsed.data.change].test(ask)) return denied();
  const { change, target, value = '', slot, rule } = parsed.data;
  const snapshot = refs.snapshot;
  if (change === 'checkin') {
    if (/(?:全部|所有|一键|批量|\ball\b)/i.test(ask)) return chosen({ method: 'account.checkin', params: {} });
    return denied('本机签到会处理所有支持的账号。要为所有支持的账号签到吗？');
  }
  if (change === 'group_template') {
    const kind = value === 'steady' || value === 'thrifty' || value === 'smart' ? value : undefined;
    return kind && askedValue(ask, kind) ? chosen({ method: 'group.create', params: { kind } }) : denied('请说明要套用 Smart、Thrifty 或 Steady 路由模板。');
  }
  if (change === 'account_enabled' || change === 'account_alias' || change === 'unrest' || change === 'auto_reset' || change === 'spend_reset' || change === 'pool_weight') {
    const matches = refs.mentioned('accounts', ask, target);
    const choices: Choice[] = [];
    for (const entry of matches) {
      const pick = (action: BotWrite) => choices.push({ label: targetLabel(entry, snapshot), action });
      const accountPin = entry.id;
      if (change === 'account_enabled' || change === 'auto_reset') {
        const enabled = bool(ask, value);
        if (enabled !== undefined) {
          pick(change === 'account_enabled' ? { method: 'account.update', params: { accountPin, enabled } }
            : { method: 'quota.setAutoReset', params: { accountPin, enabled } });
        }
      } else if (change === 'account_alias') {
        const proposed = actionSchemas['account.update'].safeParse({ accountPin, alias: value });
        if (proposed.success && value && (ask.trim().replace(/[。！!]$/, '').endsWith(value) || ask.includes(`「${value}」`) || ask.includes(`"${value}"`))) {
          pick({ method: 'account.update', params: proposed.data });
        }
      } else if (change === 'unrest') {
        const seats = snapshot.seatHealth.filter(seat => seat.accountPin === accountPin && seat.state === 'resting' && seat.canUnrest);
        if (seats.length === 1) pick({ method: 'seat.unrest', params: { restKey: seats[0]!.restKey } });
      } else if (change === 'spend_reset') {
        const matches = [
          { id: '5h', match: /(?:5\s*小时|五小时|\b5h\b)/i },
          { id: 'weekly', match: /周窗口|每周|\bweekly\b/i },
          { id: 'team', match: /团队窗口|\bteam\b/i },
        ].filter(window => window.match.test(ask));
        if (matches.length > 1) return denied('一次只能为指定账号重置一个窗口。');
        pick({ method: 'quota.spendReset', params: { accountPin, window: matches[0]?.id } });
      } else {
        const weight = Number(value);
        if (changeVerb.test(ask) && entry.provider && Number.isFinite(weight) && weight >= 0 && askedValue(ask, value)) {
          pick({ method: 'provider.setPoolAndPolicy', params: { providerId: entry.provider, accountWeights: { [accountPin]: weight } } });
        }
      }
    }
    if (matches.length > 1) return { kind: 'question', text: '有多个同名或被选中的账号。要处理哪一个？', choices };
    return choices[0] ? chosen(choices[0].action) : denied(matches.length ? '请说明这个账号要做的具体变更，也可以从号池页核对当前能力。' : '请明确说出账号名称。');
  }
  if (change === 'pool_strategy' || change === 'pool_429' || change === 'pool_5xx') {
    const matches = refs.mentioned('providers', ask, target);
    if (matches.length !== 1) return denied('请说明要修改哪个供应商的号池。');
    const providerId = matches[0]!.id;
    if (change === 'pool_strategy') {
      const direct = askedValue(ask, value) || (value === 'pace-drain' && ask.includes('临期优先'));
      return direct && changeVerb.test(ask) ? chosen({ method: 'provider.setPoolAndPolicy', params: { providerId, poolStrategy: value } }) : denied();
    }
    const on = bool(ask, value);
    return on === undefined ? denied() : chosen({ method: 'provider.setPoolAndPolicy', params: {
      providerId, ...(change === 'pool_429' ? { limitRestOff: !on } : { restCapOff: !on }),
    } });
  }
  if (change.startsWith('agent_')) {
    const matches = refs.mentioned('agents', ask, target);
    if (matches.length !== 1) return denied('请说明要修改哪个 Agent。');
    const agentId = matches[0]!.id;
    const agent = snapshot.agents.find(a => a.id === agentId)!;
    const mentioned = agent.extraSlots.filter(s => literalIncludes(ask, s.label) || literalIncludes(ask, s.slotId));
    if (mentioned.length > 1) return denied('请说明要改哪个模型槽位。');
    const slotId = mentioned[0]?.slotId;
    if ((slot && slot !== 'main' && slot !== slotId) || (!slotId && /副槽|子代理|轻量槽/i.test(ask))) return denied('请说明要改哪个模型槽位。');
    if (change === 'agent_model') {
      const model = refs.entries.models.find(entry => entry.ref === value);
      const requested = model?.id ?? value;
      return changeVerb.test(ask) && (askedValue(ask, requested) || (model && askedValue(ask, model.label))) ?
        chosen({ method: 'agent.setModel', params: { agentId, slotId, model: requested } }) : denied('请说明要切换到哪个模型。');
    }
    if (change === 'agent_effort') {
      return changeVerb.test(ask) && askedValue(ask, value) ? chosen({ method: 'agent.setEffort', params: { agentId, slotId, effort: value } }) : denied();
    }
    const enabled = bool(ask, value);
    const tier = enabled ? agent.supportedServiceTiers[0] : 'off';
    return enabled === undefined || !tier ? denied('请明确开启或关闭 Fast，并核对该 Agent 是否支持。') :
      chosen({ method: 'agent.setServiceTier', params: { agentId, tier } });
  }
  if (change === 'profile_apply' || change === 'profile_delete') {
    const matches = refs.mentioned('profiles', ask, target);
    if (matches.length !== 1) return denied('请说明要处理哪个 Profile。');
    return chosen({ method: change === 'profile_apply' ? 'profile.apply' : 'profile.delete', params: { name: matches[0]!.id } });
  }
  const matches = refs.mentioned('groups', ask, target);
  if (matches.length !== 1) return denied('请说明要处理哪个路由组。');
  const groupId = matches[0]!.id;
  if (change === 'group_delete') return chosen({ method: 'group.delete', params: { groupId } });
  const group = snapshot.routingGroups.find(group => group.id === groupId)!;
  const members = group.members.map(({ pinnedAccountLabel: _label, ...member }) => member);
  const groupParams = { groupId, strategy: group.strategy, rules: group.rules, members,
    classifierModel: group.classifierModel, intentSureThreshold: group.intentSureThreshold };
  if (change === 'group_rule') {
    const enabled = bool(ask, value);
    if (enabled === undefined || rule === undefined || !group.rules[rule - 1] || !new RegExp(`(?:第\\s*${rule}\\s*(?:条|个)|规则\\s*#?\\s*${rule}(?!\\d))`).test(ask)) {
      return denied('请说明要启用或停用第几条规则。');
    }
    return chosen({ method: 'group.update', params: { ...groupParams, rules: group.rules.map((item, index) => index === rule - 1 ? { ...item, enabled } : item) } });
  }
  const steady = /\bsteady\b|稳健/i.test(ask) && value === 'order';
  return changeVerb.test(ask) && (askedValue(ask, value) || steady) ?
    chosen({ method: 'group.update', params: { ...groupParams, strategy: value } }) : denied('请说明要恢复为哪种路由策略。');
}

export function planChatChange(input: unknown, ask: string, refs: References): Intent {
  const whole = planChange(input, ask, refs);
  if (/(?:不要|别(?:给|把|停|开|关|改|删|用|签|换)|如果|假设|能否|是否|会不会|[?？“”「」]|\b(?:if|whether|don't)\b)/iu.test(ask)) return whole;
  const clauses = ask.split(/[。；;，,\n]+|(?:然后|随后|并且)/u).map(clause => clause.trim()).filter(Boolean);
  if (clauses.length < 2) return whole;
  const targets = clauses.map(clause => planChange(input, clause, refs)).filter(intent => intent.kind === 'write');
  return targets.length === 1 ? targets[0]! : targets.length > 1 ? denied('请分开说明要办理的目标和动作。') : whole;
}

export function choiceCard(text: string, choices: Choice[]): { card: BotCard; bindings: BoundAction[] } {
  const actions = new CardActions();
  for (const choice of choices.slice(0, 10)) actions.bind(choice.label, { kind: 'write', action: choice.action });
  return { card: { cardType: 'insight', topic: 'config', title: '选择操作对象',
    sections: [{ heading: '请确认范围', rows: [{ label: '目标', value: text }] }], actions: actions.buttons }, bindings: actions.bindings };
}

export const lookupSchema = z.strictObject({ preset: botPresetSchema, target: z.string().max(12).optional(), refresh: z.boolean().optional() });
export const speedRequestSchema = z.strictObject({ target: z.string().max(12).optional() });
export const parseLookup = (arg: unknown): { preset: BotPreset; target?: string; refresh?: boolean } | undefined => {
  const result = lookupSchema.safeParse(arg);
  return result.success ? result.data : undefined;
};
export const knownAccount = (refs: References, scope: SpeedScope) => {
  const quota = scope.accountPin && allowedQuotas(refs.snapshot).find(q => q.accountPin === scope.accountPin);
  return quota ? accountRef(quota, undefined, scope.model) : undefined;
};
