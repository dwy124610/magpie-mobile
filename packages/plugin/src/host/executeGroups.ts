import type { ActionParams, RpcResult } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { readAccounts } from './access';
import type { HostAccount, HostOptions } from './access';
import { checkedWeight, recordList, requestAdmin } from './executeAdmin';
import { asObject, pinRequired, requireProvider, requireUnrestricted, resolveLiveAccount } from './executeGateway';

type Row = Record<string, unknown>;
const strategies = new Set(['smart', 'order', 'rotate', 'usage', 'pace', 'weight', 'free', 'fast', 'cheap', 'drain', 'pace-drain', 'expiring', 'free-cheap', 'fit', 'manual']);
const ruleEfforts = new Set(['on', 'low', 'medium', 'high', 'xhigh', 'max']);
const refPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]*)+$/;
const control = /[\p{Cc}\p{Cf}]/u;

function groupsWritable(options: HostOptions): void {
  requireUnrestricted(options, '修改路由组可能同步其他供应商的模型列表，无法在白名单模式安全执行');
}

function strings(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new HostError('HOST_ERROR', '本机 Magpie 的路由组状态格式无法确认');
  }
  return value as string[];
}

function groupId(id: string): string {
  if (!/^[a-z0-9][a-z0-9.-]{0,127}$/.test(id)) throw new HostError('BAD_REQUEST', '路由组 ID 不正确');
  return id;
}

function findGroup(state: Row, id: string): Row {
  const groups = recordList(state.groups).filter((g) => g.id === id && g.hidden !== true);
  if (groups.length === 1) return groups[0]!;
  if (groups.length > 1) throw new HostError('CONFLICT', '本机存在重复的路由组 ID');
  throw new HostError('NOT_FOUND', '找不到此路由组，请刷新列表');
}

function unconfirmed(): never {
  throw new HostError('HOST_ERROR', '未确认本机 Magpie 已保存路由组，请刷新检查');
}

export async function executeGroupCreate(options: HostOptions, { kind, name }: ActionParams<'group.create'>): Promise<RpcResult> {
  groupsWritable(options);
  if (kind === 'blank') throw new HostError('UNAVAILABLE', '本机 Magpie 要求新路由组至少有一个成员；请在 Mac 上添加成员后保存');
  if (name !== undefined && control.test(name)) throw new HostError('BAD_REQUEST', '路由组名称不能包含控制字符');
  const state = await requestAdmin(options, '/routing-groups');
  const template = recordList(state.templates).find((t) => t.kind === kind);
  if (!template || template.why || !strings(asObject(template.group)?.members).length) {
    throw new HostError('UNAVAILABLE', '本机模型目录暂不满足此路由组模板的要求');
  }
  const before = new Set(recordList(state.groups).map((g) => g.id));
  const after = await requestAdmin(options, '/routing-groups/template', { kind, name });
  if (!recordList(after.groups).some((g) => typeof g.id === 'string' && !before.has(g.id) && g.template === kind)) unconfirmed();
  return {};
}

export async function executeGroupDelete(options: HostOptions, { groupId: asked }: ActionParams<'group.delete'>): Promise<RpcResult> {
  groupsWritable(options);
  const id = groupId(asked);
  findGroup(await requestAdmin(options, '/routing-groups'), id);
  const after = await requestAdmin(options, '/routing-groups/delete', { id });
  if (recordList(after.groups).some((g) => g.id === id && g.hidden !== true)) unconfirmed();
  return {};
}

export async function executeGroupUpdate(options: HostOptions, params: ActionParams<'group.update'>): Promise<RpcResult> {
  groupsWritable(options);
  const id = groupId(params.groupId);
  const { name, members, rules, strategy, classifierModel, intentSureThreshold } = params;
  if (!members.length || members.every((m) => !m.enabled)) throw new HostError('BAD_REQUEST', '路由组至少需要一个启用的成员');
  if (name !== undefined && control.test(name)) throw new HostError('BAD_REQUEST', '路由组名称不能包含控制字符');
  for (const m of members) {
    if (!refPattern.test(m.target)) throw new HostError('BAD_REQUEST', '路由组成员必须使用完整的模型或路由组 ID');
    if (m.weight !== undefined) checkedWeight(m.weight);
    if (m.pinnedAccountPin !== undefined) pinRequired(m.pinnedAccountPin);
  }
  const state = await requestAdmin(options, '/routing-groups');
  const current = findGroup(state, id);
  const routing = strategy === 'smart' ? '' : strategy;
  if (!strategies.has(strategy) && routing !== current.routing &&
    !recordList(state.jsRoutings ?? []).some((r) => r.id === strategy)) {
    throw new HostError('BAD_REQUEST', '本机 Magpie 不支持此路由组策略');
  }
  // The mobile snapshot cannot round-trip these native features. Do not turn
  // a dynamic member into a fixed member or silently discard a rule condition.
  const advanced = (rule: Row): boolean => rule.pause === true || rule.compact === true || rule.time != null || Boolean(rule.useEffort) ||
    ['more', 'folders', 'exceptFolders', 'where'].some((key) => Array.isArray(rule[key]) && (rule[key] as unknown[]).length > 0) || strings(rule.agents).length > 1;
  if (strings(current.match).length || recordList(current.rules ?? []).some(advanced)) {
    throw new HostError('UNAVAILABLE', '此路由组包含手机端无法保留的匹配模式或高级规则，请在 Mac 上编辑');
  }

  const currentMembers = strings(current.members);
  const rows = (key: string) => recordList(state[key] ?? []);
  const groupRefs = new Set(rows('groups').filter((g) => g.hidden !== true && g.disabled !== true).map((g) => g.ref));
  const modelRefs = new Set(rows('models').map((m) => m.id));
  const offered = new Set([...modelRefs, ...rows('drawers').map((m) => m.id), ...rows('deciders').map((m) => m.id), ...groupRefs]);
  const exactTargets = new Set(currentMembers.map((raw) => raw.split('#')[0]));
  const self = (ref: string) => ref === `group/${id}` || ref === current.ref;
  const accounts = new Map<string, Promise<HostAccount[]>>();
  const catalog = (provider: string): Promise<HostAccount[]> => {
    let cached = accounts.get(provider);
    if (!cached) { cached = readAccounts(options, requireProvider(options, provider)); accounts.set(provider, cached); }
    return cached;
  };
  const nativeMembers: string[] = [], off: string[] = [];
  const weights: Record<string, number> = {};
  const targets = new Map<string, string[]>();
  for (const m of members) {
    if (self(m.target)) throw new HostError('BAD_REQUEST', '路由组不能包含自身');
    if (!offered.has(m.target) && !exactTargets.has(m.target)) throw new HostError('NOT_FOUND', '找不到此路由组成员，请刷新模型列表');
    const [provider = ''] = m.target.split('/');
    let raw = m.target;
    if (m.pinnedAccountPin) {
      if (groupRefs.has(m.target) || provider === 'group' || provider === 'auto') throw new HostError('BAD_REQUEST', '组内子路由组不能单独绑定账号');
      const account = resolveLiveAccount(await catalog(provider), m.pinnedAccountPin, m.enabled);
      // Fixed effort can be present on an existing native member. An exact
      // model match takes precedence over removing an effort suffix.
      const base = raw.replace(/:(?:off|none|minimal|low|medium|high|xhigh|max|auto)$/, '');
      if (account.provider !== provider || !account.models.includes(raw) && (base === raw || !account.models.includes(base)) &&
        (m.enabled || !currentMembers.includes(`${raw}#${account.id}`))) {
        throw new HostError('FORBIDDEN', '绑定账号不提供此成员的模型');
      }
      raw += `#${account.id}`;
    } else if (!currentMembers.includes(raw)) {
      const oldPins = currentMembers.filter((member) => member.startsWith(`${raw}#`)).map((member) => member.slice(raw.length + 1));
      if (oldPins.length) {
        const live = await catalog(provider);
        if (oldPins.some((old) => !live.some((a) => a.id === old))) {
          throw new HostError('CONFLICT', '已有成员绑定的账号已不可用，请在 Mac 上确认后再改为不绑定');
        }
      }
    }
    if (nativeMembers.includes(raw)) throw new HostError('BAD_REQUEST', '路由组不能包含重复的模型和账号组合');
    nativeMembers.push(raw);
    if (!m.enabled) off.push(raw);
    if (m.weight !== undefined && m.weight > 1) weights[raw] = m.weight;
    targets.set(m.target, [...targets.get(m.target) ?? [], raw]);
  }

  const ruleIds = new Set<string>();
  const nativeRules = rules.map((rule) => {
    if (ruleIds.has(rule.id)) throw new HostError('BAD_REQUEST', '路由规则 ID 不能重复');
    ruleIds.add(rule.id);
    const uses = targets.get(rule.targetModel);
    const use = uses?.[0];
    if (!use || uses.length !== 1) throw new HostError('BAD_REQUEST', '规则目标必须是路由组中唯一的成员');
    if (rule.enabled === off.includes(use)) {
      throw new HostError('UNAVAILABLE', '本机 Magpie 不支持独立启停单条路由规则，请在 Mac 上调整规则或成员');
    }
    if (rule.hasImage === false) throw new HostError('UNAVAILABLE', '本机 Magpie 不支持仅匹配不含图片的路由规则');
    const effort = rule.reasoning?.trim() || undefined;
    const intent = rule.intent?.trim().replace(/\s+/gu, ' ') || undefined;
    const tokens = rule.minContextTokens || undefined;
    if (intent && (control.test(intent) || [...intent].length > 200) || effort && !ruleEfforts.has(effort) ||
      rule.agentId && !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(rule.agentId)) throw new HostError('BAD_REQUEST', '路由规则的意图、推理档位或 Agent 条件不正确');
    if (!intent && !tokens && !rule.hasImage && !effort && !rule.agentId) throw new HostError('BAD_REQUEST', '每条路由规则至少需要一个条件');
    return { use, intent, tokens, images: rule.hasImage, effort, agents: rule.agentId ? [rule.agentId] : undefined };
  });
  const classifier = classifierModel ?? '';
  if (strings(current.classifierMore).length && classifier !== current.classifier) {
    throw new HostError('UNAVAILABLE', '此路由组使用多级分类模型，请在 Mac 上修改分类模型');
  }
  const needsClassifier = current.effort === 'auto' || nativeRules.some((rule) => rule.intent);
  if (classifier && (!refPattern.test(classifier) || self(classifier) ||
    !modelRefs.has(classifier) && !groupRefs.has(classifier) && !rows('deciders').some((m) => m.id === classifier))) {
    throw new HostError('BAD_REQUEST', '分类模型必须是本机可用的其他模型或路由组');
  }
  if (Boolean(classifier) !== needsClassifier) {
    throw new HostError('BAD_REQUEST', needsClassifier ? '意图规则需要分类模型' : '请先添加意图规则再选择分类模型');
  }

  // Admin merges over the live native Group; fields outside v1 are never
  // supplied. Using the exact existing ID cannot take the rename branch.
  const after = await requestAdmin(options, '/routing-groups/update', {
    id, name, routing, members: nativeMembers, off, weights, rules: nativeRules, classifier, intentSure: intentSureThreshold ?? null,
  });
  const saved = findGroup(after, id);
  if ((saved.routing ?? '') !== routing || (saved.classifier ?? '') !== classifier || (saved.intentSure ?? undefined) !== intentSureThreshold ||
    name !== undefined && saved.name !== name || JSON.stringify(strings(saved.members)) !== JSON.stringify(nativeMembers) ||
    JSON.stringify(strings(saved.off)) !== JSON.stringify(off) || recordList(saved.rules ?? []).length !== nativeRules.length ||
    Object.entries(weights).some(([member, weight]) => asObject(saved.weights)?.[member] !== weight)) unconfirmed();
  return {};
}
