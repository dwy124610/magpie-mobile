import { createHash } from 'node:crypto';
import { allowedQuotas } from '@magpie-mobile/protocol';
import type { BotMutation, BotWindow } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import type { BotCapabilities, BotWrite, Quota, Snapshot } from './types';

const yes = (enabled: boolean) => enabled ? '开启' : '关闭';
const status = (enabled: boolean) => enabled ? '已启用' : '已停用';
const short = (text: string) => text.slice(0, 150);
const read = <T>(value: T | undefined, message: string): T => {
  if (value === undefined) throw new HostError('NOT_FOUND', message);
  return value;
};
const permit = (ok: boolean, message: string) => {
  if (!ok) throw new HostError('UNAVAILABLE', message);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const destructive = (action: BotWrite) => ['quota.spendReset', 'profile.delete', 'group.delete'].includes(action.method);

function quotaFor(snapshot: Snapshot, pin: string): Quota {
  if (snapshot.allowedProvider && snapshot.quotas.some(q => q.accountPin === pin && q.providerId !== snapshot.allowedProvider)) {
    throw new HostError('FORBIDDEN', '此操作只允许在指定供应商内进行');
  }
  return read(allowedQuotas(snapshot).find(q => q.accountPin === pin), '找不到此账号，请回号池页核对');
}

const windows: Array<BotWindow & { field: 'fiveHour' | 'weekly' | 'team' }> = [
  { id: '5h', label: '5 小时窗口', field: 'fiveHour' }, { id: 'weekly', label: '每周窗口', field: 'weekly' }, { id: 'team', label: '团队窗口', field: 'team' },
];
export function resetChoices(snapshot: Snapshot, capability: BotCapabilities['reset'], pin: string, now: number): BotWindow[] {
  const quota = quotaFor(snapshot, pin);
  const reset = quota.resets;
  permit(capability !== 'none' && quota.enabled && quota.signInStatus === 'ok', '本机暂不支持为此账号使用重置卡');
  if (!reset?.count) throw new HostError('CONFLICT', '没有可用的重置卡');
  const active = reset.cards?.filter(card => !card.expiresAt || Date.parse(card.expiresAt) > now);
  const known = Boolean(reset.cards?.length);
  if (known && !active?.length) throw new HostError('CONFLICT', '没有仍在有效期内的重置卡');
  if (capability === 'generic') {
    permit(quota.providerId === 'codex', '本机仅支持 Codex 通用重置卡');
    return [];
  }
  if (!reset.byWindow) return [];
  const available = windows.filter(({ id, field }) => known ? active?.some(card => card.window === id) : (reset[field] ?? 0) > 0);
  if (!available.length) throw new HostError('CONFLICT', '没有可核实的重置窗口，请在 Mac 上检查');
  return available.map(({ id, label }) => ({ id, label }));
}

type Field = { label: string; before: string; target: string; after: (snapshot: Snapshot) => string | undefined };
export type PreparedWrite = {
  title: string;
  confirmLabel?: string;
  fields: Field[];
  preview: string;
};

export function prepareWrite(snapshot: Snapshot, action: BotWrite, caps: BotCapabilities, now: number): PreparedWrite {
  const { params } = action;
  const fields: Field[] = [];
  let title = '';
  let confirmLabel: string | undefined;
  let version: unknown;
  const field = (label: string, before: string, target: string, after: Field['after']) => fields.push({ label: short(label), before, target, after });
  const provider = (id: string, state = snapshot) => state.providers.find(p => p.providerId === id);
  const account = (id: string, state: Snapshot) => allowedQuotas(state).find(q => q.accountPin === id);
  const requireNormal = (note: string) => permit(!snapshot.allowedProvider, note);
  switch (action.method) {
    case 'account.update': {
      const p = action.params;
      const q = quotaFor(snapshot, p.accountPin);
      permit(!snapshot.allowedProvider && snapshot.canUpdateAccounts === true, '本机暂不支持修改此账号，请在 Mac 上检查浏览器访问');
      title = `${short(q.displayLabel).slice(0, 120)}的账号设置`;
      if (p.enabled !== undefined) field('账号状态', status(q.enabled), status(p.enabled), state => {
        const enabled = account(p.accountPin, state)?.enabled;
        return enabled === undefined ? undefined : status(enabled);
      });
      if (p.alias !== undefined) field('账号备注', q.displayLabel, p.alias, state => account(p.accountPin, state)?.displayLabel);
      break;
    }
    case 'seat.unrest': {
      const p = action.params;
      const seat = read(snapshot.seatHealth.find(s => s.restKey === p.restKey && s.state === 'resting'), '此席位已结束冷却');
      quotaFor(snapshot, seat.accountPin);
      permit(seat.canUnrest && !snapshot.allowedProvider, '本机不能解除此席位冷却');
      title = `解除${seat.displayLabel.slice(0, 120)}冷却`;
      field('席位冷却', '正在冷却', '已解除', state => state.seatHealth.some(s => s.restKey === p.restKey && s.state === 'resting') ? '正在冷却' : '已解除');
      break;
    }
    case 'quota.setAutoReset': {
      const p = action.params;
      const q = quotaFor(snapshot, p.accountPin);
      permit(caps.autoReset && !snapshot.allowedProvider && q.providerId === 'codex' && !!q.resets, '本机不能为此账号修改自动用卡');
      title = `${q.displayLabel.slice(0, 110)}的临期自动用卡`;
      field('临期自动用卡', yes(q.resets!.autoSpendExpiring), yes(p.enabled), state => {
        const value = account(p.accountPin, state)?.resets?.autoSpendExpiring;
        return value === undefined ? undefined : yes(value);
      });
      break;
    }
    case 'quota.spendReset': {
      const p = action.params;
      const q = quotaFor(snapshot, p.accountPin);
      requireNormal('供应商白名单模式不支持使用重置卡');
      const options = resetChoices(snapshot, caps.reset, p.accountPin, now);
      const option = options.find(option => option.id === p.window);
      if ((options.length && !option) || (!options.length && p.window)) throw new HostError('BAD_REQUEST', '请选择宿主提供的重置窗口');
      title = `为${q.displayLabel.slice(0, 100)}使用重置卡`;
      confirmLabel = '使用 1 张重置卡';
      const key = windows.find(option => option.id === p.window)?.field ?? 'count';
      const before = q.resets?.[key] ?? q.resets!.count;
      version = q.resets;
      field(option?.label ?? '通用重置卡', `${before} 张`, `${before - 1} 张`, state => {
        const resets = account(p.accountPin, state)?.resets;
        return resets ? `${resets[key] ?? resets.count} 张` : undefined;
      });
      break;
    }
    case 'account.checkin': {
      requireNormal('一键签到可能涉及其他供应商，白名单模式无法执行');
      permit(caps.checkin && !action.params.accountPin, '本机只支持为所有可签到的账号批量签到');
      const eligible = (state: Snapshot) => allowedQuotas(state).filter(q => q.checkin?.enabled && q.signInStatus === 'ok');
      const current = eligible(snapshot);
      const checked = (state: Snapshot) => eligible(state).filter(q => q.checkin?.checkedInToday).length;
      if (!current.length) throw new HostError('UNAVAILABLE', '本机没有可核实的签到账号');
      title = '为所有支持的账号签到';
      field('今日已签到', `${checked(snapshot)} / ${current.length} 个`, `${current.length} / ${current.length} 个`, state =>
        `${checked(state)} / ${eligible(state).length} 个`);
      break;
    }
    case 'provider.setPoolAndPolicy': {
      const p = action.params;
      if (snapshot.allowedProvider && snapshot.allowedProvider !== p.providerId) throw new HostError('FORBIDDEN', '此操作只允许在指定供应商内进行');
      requireNormal('供应商白名单模式无法修改号池策略');
      permit(caps.pools, '本机未提供号池管理接口');
      const pool = read(provider(p.providerId), '找不到要修改的供应商号池');
      title = `${pool.providerName.slice(0, 120)}号池`;
      if (p.poolStrategy !== undefined) {
        permit(pool.availablePoolStrategies.includes(p.poolStrategy), '此号池不支持请求的策略');
        field('号池策略', pool.poolStrategy, p.poolStrategy, state => provider(p.providerId, state)?.poolStrategy);
      }
      for (const [pin, weight] of Object.entries(p.accountWeights ?? {})) {
        const seat = quotaFor(snapshot, pin);
        if (seat.providerId !== p.providerId) throw new HostError('FORBIDDEN', '此账号不属于要修改的号池');
        field(`${seat.displayLabel}权重`, String(seat.weight ?? '默认'), String(weight || '默认'), state => {
          const match = account(pin, state);
          return match && String(match.weight ?? '默认');
        });
      }
      for (const [key, name] of [['limitRestOff', '429 冷却'], ['restCapOff', '5xx 冷却']] as const) {
        if (p[key] === undefined) continue;
        field(name, yes(!pool[key]), yes(!p[key]), state => {
          const found = provider(p.providerId, state);
          return found && yes(!found[key]);
        });
      }
      break;
    }
    case 'agent.setModel':
    case 'agent.setEffort':
    case 'agent.setServiceTier': {
      requireNormal('供应商白名单模式无法修改 Agent');
      permit(caps.slots, '本机未提供 Agent 设置');
      const p = action.params;
      const agentAt = (state: Snapshot) => state.agents.find(a => a.id === p.agentId);
      const agent = read(agentAt(snapshot), '找不到此 Agent');
      const slotId = 'slotId' in p ? p.slotId : undefined;
      const slotAt = (state: Snapshot) => slotId ? agentAt(state)?.extraSlots.find(s => s.slotId === slotId) : agentAt(state);
      const target = read(slotAt(snapshot), '找不到此 Agent 槽位');
      title = `${agent.name.slice(0, 80)}${'label' in target ? ` · ${target.label.slice(0, 45)}` : ''}`;
      if (action.method === 'agent.setModel') {
        const model = action.params.model;
        permit(agent.availableModels.includes(model) || ('allowSameAsMain' in target && target.allowSameAsMain && model === 'same'),
          '此槽位没有请求的模型');
        field('模型', target.currentModel || '未选择', model, state => slotAt(state)?.currentModel);
      } else if (action.method === 'agent.setEffort') {
        const effort = action.params.effort;
        permit(target.supportedEfforts.includes(effort), '此槽位不支持请求的推理档位');
        field('推理档位', target.effort || '默认', effort, state => slotAt(state)?.effort);
      } else {
        const tier = action.params.tier;
        permit(tier === 'off' || agent.supportedServiceTiers.includes(tier), '此 Agent 不支持请求的 Fast 档位');
        field('Fast 档位', agent.serviceTier, tier, state => agentAt(state)?.serviceTier);
      }
      break;
    }
    case 'profile.apply':
    case 'profile.delete': {
      requireNormal('供应商白名单模式无法执行全局 Profile 操作');
      permit(caps.profiles, '本机未提供 Profile 操作');
      const name = action.params.name;
      const get = (state: Snapshot) => state.profiles.find(p => p.name === name);
      const profile = read(get(snapshot), '找不到此 Profile');
      if (action.method === 'profile.delete') {
        title = `删除 Profile「${name.slice(0, 100)}」`;
        confirmLabel = '删除这个 Profile';
        version = profile;
        field('预设', profile.active ? '当前活动预设' : '已保存', '已删除', state => get(state) ? '仍存在' : '已删除');
      } else {
        title = `应用 Profile「${name.slice(0, 100)}」`;
        field('当前预设', snapshot.profiles.find(p => p.active)?.name ?? '默认配置', name, state => state.profiles.find(p => p.active)?.name);
      }
      break;
    }
    case 'group.create': {
      requireNormal('供应商白名单模式无法修改路由组');
      permit(caps.groups, '本机未提供路由组管理接口');
      const p = action.params;
      const template = read(snapshot.groupTemplates.find(template => template.kind === p.kind && template.ready), '此路由模板当前不可用');
      const old = new Set(snapshot.routingGroups.map(group => group.id));
      title = `创建路由组 · ${template.title.slice(0, 100)}`;
      field('路由组', '尚未创建', '已创建', state => state.routingGroups.some(group => !old.has(group.id) && (!p.name || group.name === p.name)) ? '已创建' : undefined);
      break;
    }
    case 'group.delete':
    case 'group.update': {
      requireNormal('供应商白名单模式无法修改路由组');
      permit(caps.groups, '本机未提供路由组管理接口');
      const groupId = action.params.groupId;
      const get = (state: Snapshot) => state.routingGroups.find(g => g.id === groupId);
      const group = read(get(snapshot), '找不到此路由组');
      if (action.method === 'group.delete') {
        title = `删除路由组「${group.name.slice(0, 100)}」`;
        confirmLabel = '删除这个路由组';
        version = group;
        field('路由组', '仍在使用', '已删除', state => get(state) ? '仍存在' : '已删除');
      } else {
        const p = action.params;
        title = `路由组「${group.name.slice(0, 100)}」`;
        const members = group.members.map(({ pinnedAccountLabel: _label, ...member }) => member);
        const rules = group.rules;
        const updated = p.rules.filter((rule, i) => rule.enabled !== rules[i]?.enabled);
        permit(same(members, p.members) && p.classifierModel === group.classifierModel &&
          p.intentSureThreshold === group.intentSureThreshold && (p.name === undefined || p.name === group.name) &&
          p.rules.length === rules.length && p.rules.every((rule, i) => same({ ...rule, enabled: rules[i]?.enabled }, rules[i])) &&
          updated.length <= 1 && !(updated.length && group.strategy !== p.strategy),
        '路由组在办理前已有变化，请重新选择');
        permit(group.availableStrategies.includes(p.strategy), '此路由组不支持请求的策略');
        if (updated[0]) {
          const rule = updated[0];
          field(short(rule.intent || rule.targetModel), status(!rule.enabled), status(rule.enabled), state => {
            const actual = get(state)?.rules.find(candidate => candidate.id === rule.id);
            return actual && status(actual.enabled);
          });
        } else {
          field('主策略', group.strategy, p.strategy, state => get(state)?.strategy);
        }
      }
      break;
    }
  }
  if (!fields.length) throw new HostError('BAD_REQUEST', '没有需要办理的明确变更');
  if (fields.length > 20) throw new HostError('BAD_REQUEST', '一次最多处理 20 项变更');
  const preview = createHash('sha256').update(JSON.stringify([params, fields.map(({ label, before, target }) => [label, before, target]), version])).digest('hex');
  return { title, confirmLabel, fields, preview };
}

export const planDiffs = (prepared: PreparedWrite) => prepared.fields.map(({ label, before, target }) => ({
  label, before: before.slice(0, 512), after: target.slice(0, 512),
}));
export function readback(prepared: PreparedWrite, snapshot: Snapshot) {
  const actual = prepared.fields.map(field => field.after(snapshot));
  const diffs: BotMutation['diffs'] = prepared.fields.map(({ label, before }, i) => ({
    label, before: before.slice(0, 512), after: (actual[i] ?? '待到业务页核对').slice(0, 512),
  }));
  return { matched: prepared.fields.every((field, i) => actual[i] === field.target), diffs };
}
