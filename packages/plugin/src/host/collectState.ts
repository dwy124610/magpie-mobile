import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { AgentModelSlot, MagpieStateSnapshot, ServiceTier } from '@magpie-mobile/protocol';
import type { HostOptions } from './access';
import { opaquePin, readJSON } from './access';
import type { Accounts } from './collectAccounts';
import { agentIdOf, agentName, array, count, iso, number, ref, refs, row, serviceTier, shortFolder, str, sumCounts, text, unique } from './collectSafe';
import type { Row } from './collectSafe';
import { sessionUsageKey, type SessionUsage } from './nativeUsage';

// appdir.Cache: the installed instance uses the XDG (or home) cache; portable
// instances use Config/cache. Don't look in the installed user's cache for a
// standalone configDir (including every isolated fixture).
export function cacheOptions(options: HostOptions): HostOptions {
  const dir = (name: string, fallback: string) => {
    const value = process.env[name];
    return value && isAbsolute(value) ? value : join(homedir(), fallback);
  };
  const installed = join(dir('XDG_CONFIG_HOME', '.config'), 'magpie');
  const configDir = resolve(options.configDir) === installed ? join(dir('XDG_CACHE_HOME', '.cache'), 'magpie') : join(options.configDir, 'cache');
  return { ...options, configDir };
}

export async function desktopCache(options: HostOptions, key: 'agents' | 'providers', version: string | undefined): Promise<Row> {
  const file = row(await readJSON(cacheOptions(options), `${key}-state.json`));
  return str(file.version) && (!version || file.version === version) ? row(file[key === 'agents' ? 'state' : 'providers']) : {};
}

const noTier: ServiceTier[] = [];
export function fieldsOptions(field: Row, state: Row): Row[] {
  const list = count(field.list) ?? 0;
  if (!list) return array(field.options).map(row);
  const options = array(state.options);
  return array(array(state.optionLists)[list - 1]).flatMap((index) => {
    const i = count(index);
    return i !== undefined && i < options.length ? [row(options[i])] : [];
  });
}

function modelOf(field: Row, choices: Row[], live: unknown): string {
  return ref(live) ?? ref(choices.find((o) => o.value === field.value)?.ref) ?? ref(field.value) ?? '';
}

const extraModelSlots = new Map<string, string[]>([
  ['claude', ['opus', 'sonnet', 'haiku', 'fable', 'subagent', 'advisor']],
  ['claude-desktop', ['opus', 'sonnet', 'haiku', 'subagent_model']],
  ['codex', ['subagent_model', 'compact_model']],
  // The gateway only returns selected models; an unset small model is still editable.
  ['opencode', ['small']],
  ['agy', ['subagent']],
]);
const subagentSettings = new Map([['codex', 'codexSubagentModel'], ['claude-desktop', 'desktopSubagentModel'], ['agy', 'agySubagentModel']]);
const subagentField = (agent: string) => agent === 'agy' ? 'subagent' : 'subagent_model';
const followingMain = (agent: string, key: string) => agent === 'codex' && key === 'subagent_model' ||
  agent === 'claude' && ['opus', 'sonnet', 'haiku', 'fable', 'subagent'].includes(key);
const isFast = (entry: Row) => entry.canFast === true || entry.ownFast === true || str(entry.fastFor) !== '';
const canUltra = (entry: Row) => entry.canUltra === true || entry.ultraOk === true;

export function agentServiceTier(settings: Row, agentId: string, model: string): ServiceTier | 'off' {
  // Gateway picks and model-wide tiers can reapply acceleration after Codex's
  // default tier has removed the client's own service_tier.
  return refs(row(settings.ultraPicks)[agentId]).includes(model) ? 'ultrafast'
    : refs(row(settings.fastPicks)[agentId]).includes(model) ? 'priority'
    : serviceTier(row(settings.modelTiers)[model]) ?? (agentId === 'codex' ? serviceTier(settings.codexServiceTier) : undefined) ?? 'off';
}

export function collectAgents(desktop: Row, selected: Row, providers: Row, settings: Row, accounts: Accounts): MagpieStateSnapshot['agents'] {
  const cached = new Map(array(desktop.agents).map(row).map((agent) => [str(agent.id), agent]));
  const models = new Map<string, Row>();
  for (const p of array(providers.providers).map(row)) for (const m of array(p.models).map(row)) models.set(`${str(p.id)}/${str(m.id)}`, m);
  const fills = unique([...accounts.byPin.values()].filter((account) => account.on).flatMap((account) => refs(account.models)));
  const modelEfforts = (model: string): string[] => {
    const m = models.get(model);
    return m?.reasonless === true ? [] : refs(m?.kept ?? m?.efforts);
  };
  return unique([...Object.keys(selected), ...cached.keys()]).flatMap((id) => {
    if (agentIdOf(id) === 'unknown') return [];
    const a = cached.get(id) ?? {};
    const picks = row(selected[id]);
    const fields = new Map(array(a.fields).map(row).map((field) => [str(field.key), field]));
    const main = fields.get('model') ?? {};
    const options = fieldsOptions(main, desktop);
    const currentModel = modelOf(main, options, picks.model);
    const currentOption = options.find((o) => o.ref === currentModel || (currentModel !== '' && o.value === currentModel)) ?? {};
    const currentFacts = models.get(currentModel) ?? {};
    const effort = row(fields.get('effort'));
    const pickOptions = options.flatMap((o) => ref(o.ref) ?? []);
    const tiers: ServiceTier[] = isFast(currentOption) || isFast(currentFacts) ? ['priority'] : noTier;
    const supportedServiceTiers = canUltra(currentOption) || canUltra(currentFacts) ? ['priority', 'ultrafast'] as ServiceTier[] : tiers;
    const currentTier = agentServiceTier(settings, id, currentModel);
    const knownSlots = extraModelSlots.get(id) ?? [];
    const keys = unique([...Object.keys(picks).filter((k) => k !== 'model'), ...knownSlots]);
    const extraSlots: AgentModelSlot[] = keys.flatMap((slotId) => {
      if (!ref(slotId) || !/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(slotId)) return [];
      const field = fields.get(slotId);
      const name = subagentSettings.get(id);
      const cfg = name && slotId === subagentField(id) ? settings[name] : undefined;
      // A live OpenCode record omits `small` when the native slot is reset.
      // Its desktop cache is still useful for the editor, but not for this value.
      const liveSmall = id === 'opencode' && slotId === 'small' && Object.hasOwn(selected, id);
      const slot = liveSmall ? ref(picks.small) ?? '' : modelOf(row(field), fieldsOptions(row(field), desktop), cfg ?? picks[slotId]);
      if (!field && !Object.hasOwn(picks, slotId) && cfg === undefined) return [];
      const effortField = row(fields.get(`${slotId.replace(/_model$/, '')}_effort`));
      const slotEffort = ref(effortField.value) ?? (id === 'claude-desktop' && slotId === 'subagent_model' ? ref(settings.desktopSubagentEffort) : undefined);
      const effortOptions = refs(fieldsOptions(effortField, desktop).map((o) => o.value));
      // OpenCode exposes Effort for the main model, not the small model.
      const supportedEfforts = id === 'opencode' && slotId === 'small' ? [] : effortOptions.length ? effortOptions : modelEfforts(slot || currentModel);
      return [{ slotId, label: text(field?.label) ?? slotId, currentModel: slot === 'lead' && id === 'codex' ? '' : slot,
        effort: slotEffort, supportedEfforts, allowSameAsMain: followingMain(id, slotId) }];
    });
    const effortOptions = refs(fieldsOptions(effort, desktop).map((o) => o.value));
    return [{ id, name: text(a.name) ?? agentName(id), installed: a.cliMissing !== true, connected: a.wired === true || Object.hasOwn(selected, id), currentModel,
      effort: ref(effort.value), supportedEfforts: effortOptions.length ? effortOptions : modelEfforts(currentModel),
      serviceTier: currentTier,
      supportedServiceTiers, extraSlots, availableModels: unique([...(pickOptions.length ? pickOptions : fills), ...(currentModel ? [currentModel] : [])]),
      requiresRestart: (count(a.stale) ?? 0) > 0 || Object.keys(row(a.appRestart)).length > 0 || a.appBack === true }];
  });
}

export function collectProfiles(file: Row, desktop: Row): MagpieStateSnapshot['profiles'] {
  const active = new Set(array(desktop.profiles).map(row).filter((p) => p.inUse === true).map((p) => str(p.name)));
  // Model picks alone do not establish full equality with a saved profile.
  return Object.keys(file).sort().flatMap((name) => {
    const label = text(name, 80);
    return label && label === name ? [{ name: label, active: active.has(name) }] : [];
  });
}

const groupStrategies = ['smart', 'order', 'rotate', 'usage', 'pace', 'weight', 'free', 'fast', 'cheap', 'drain', 'pace-drain', 'expiring', 'free-cheap', 'fit', 'manual'];
export function collectGroups(file: Row, desktop: Row, accounts: Accounts): MagpieStateSnapshot['routingGroups'] {
  const groups = new Map(array(file.groups).map(row).map((g) => [str(g.id), g]));
  const custom = refs(array(desktop.jsRoutings).map((r) => row(r).id));
  return unique([...refs(file.groupOrder), ...groups.keys()]).flatMap((id) => {
    const g = groups.get(id);
    if (!g || !ref(id)) return [];
    const off = new Set(array(g.off));
    const weights = row(g.weights);
    function member(value: unknown) {
      const raw = str(value);
      const i = raw.indexOf('#');
      const target = ref(i < 0 ? raw : raw.slice(0, i));
      if (!target) return;
      const account = i < 0 ? undefined : accounts.identify(target.split('/', 1)[0] ?? '', raw.slice(i + 1));
      return { target, pinnedAccountPin: account?.opaquePin, pinnedAccountLabel: account && accounts.traceLabel(account),
        enabled: !off.has(raw) && (i < 0 || !!account), weight: number(weights[raw]) };
    }
    const strategy = ref(g.routing) ?? 'smart';
    const classifierModel = ref(g.classifier);
    const intentSure = number(g.intentSure);
    const rules = array(g.rules).map(row).flatMap((r, i) => {
      const out = member(r.use);
      if (!out) return [];
      const agentIds = refs(r.agents);
      const intent = text(r.intent);
      const advanced = r.pause === true || r.compact === true || r.time != null || !!str(r.useEffort) ||
        ['more', 'folders', 'exceptFolders', 'where'].some((key) => array(r[key]).length > 0) || array(r.agents).length > 1 || (!!r.intent && !intent);
      // These fields are not expressible in the mobile editor. Don't advertise a partial condition as active.
      return [{ id: String(i + 1), enabled: out.enabled && !advanced, intent, minContextTokens: count(r.tokens), hasImage: r.images === true || undefined,
        reasoning: ref(r.effort), agentId: agentIds.length === 1 ? agentIds[0] : undefined, targetModel: out.target }];
    });
    return [{ id, name: text(g.name) ?? id, strategy, availableStrategies: unique([...groupStrategies, ...custom, strategy]), classifierModel,
      intentSureThreshold: intentSure !== undefined && intentSure <= 1 ? intentSure : undefined, rules,
      members: array(g.members).flatMap((m) => member(m) ?? []) }];
  });
}

type GroupTemplates = MagpieStateSnapshot['groupTemplates'];
const templateLabels: Pick<GroupTemplates[number], 'kind' | 'title' | 'summary'>[] = [
  { kind: 'smart', title: 'Smart', summary: '按任务难度分流' },
  { kind: 'thrifty', title: 'Thrifty', summary: '优先省钱' },
  { kind: 'steady', title: 'Steady', summary: '多个供应商故障转移' },
];
const checkTemplate = '请在 Mac 上检查模板是否可用';
const templateNeeds = new Map([
  ['provider', '请先在 Mac 上添加可用供应商'],
  ['providers', '需要来自至少两个供应商的模型'],
  ['cheap', '需要一个适合简单任务的低成本模型'],
]);

export function unavailableTemplates(missingHint: string): GroupTemplates {
  return templateLabels.map((template) => ({ ...template, ready: false, missingHint }));
}

export function collectTemplates(templates: Row[]): GroupTemplates {
  return templateLabels.map((label) => {
    const matches = templates.filter((template) => template.kind === label.kind);
    const template = matches.length === 1 ? matches[0] : undefined;
    const members = row(template?.group).members;
    // Same readiness contract as group.create. Never project why, of, or the draft group.
    if (template && (template.why === undefined || template.why === '') && Array.isArray(members) &&
      members.length > 0 && members.every((member) => typeof member === 'string' && member.length > 0)) {
      return { ...label, ready: true };
    }
    return { ...label, ready: false, missingHint: templateNeeds.get(str(template?.need)) ?? checkTemplate };
  });
}

export function collectPresets(cache: Row): MagpieStateSnapshot['providerPresets'] {
  const presets = new Map<string, MagpieStateSnapshot['providerPresets'][number]>();
  for (const p of array(cache.presets).map(row)) {
    const id = ref(p.id);
    const name = text(p.name);
    if (id && name && p.noKey !== true && p.vertex !== true) presets.set(id, { id, name, authKind: 'api_key' });
  }
  for (const p of array(cache.plugins).map(row)) {
    const id = ref(p.id);
    const name = text(p.name);
    if (id && name && array(p.methods).some((method) => row(method).type === 'oauth')) presets.set(id, { id, name, authKind: 'browser_oauth_mac_only' });
  }
  return [...presets.values()];
}

// Recent *gateway* sessions, not transcript files. The gateway's retention and
// the user's per-agent consent limit what may be displayed here.
export function collectSessions(options: HostOptions, routes: Row[], concurrency: Row, settings: Row, cumulative?: ReadonlyMap<string, SessionUsage>): MagpieStateSnapshot['recentSessions'] {
  const consent = row(settings.sessionReads);
  if (consent.asked !== true) return [];
  const allowed = row(consent.agents);
  type Session = MagpieStateSnapshot['recentSessions'][number];
  const sessions = new Map<string, Session>();
  const nativeKeys = new Map<string, string>();
  function record(source: Row, active: boolean) {
    const agentId = agentIdOf(source.agent);
    const raw = str(source.session);
    const start = iso(active ? source.started : source.time);
    if (!raw || !start || agentId === 'unknown' || (Object.hasOwn(allowed, agentId) ? allowed[agentId] !== true : consent.all !== true)) return;
    const reported = str(row(settings.clientAgents)[agentId]) || agentId;
    const sessionId = opaquePin(options, `session\0${reported}\0${raw}`);
    nativeKeys.set(sessionId, sessionUsageKey(reported, raw));
    const started = new Date(start);
    const updated = !active && source.done === true ? new Date(started.getTime() + (number(source.ms) ?? 0)) : started;
    const updatedAt = Number.isFinite(updated.getTime()) && updated.getUTCFullYear() <= 9999 ? updated.toISOString() : start;
    const last = sessions.get(sessionId);
    const recent = !last || updatedAt >= last.updatedAt;
    const folder = shortFolder(source.folder);
    const model = ref(source.served) ?? ref(source.model);
    const displayedAgent = recent ? agentId : last!.agentId;
    sessions.set(sessionId, { sessionId, agentId: displayedAgent, agentName: agentName(displayedAgent),
      projectFolder: (recent && folder ? folder : last?.projectFolder || folder) ?? '', title: '',
      model: (recent && model ? model : last?.model || model) ?? '', updatedAt: recent ? updatedAt : last!.updatedAt,
      activeState: active || source.done === false || last?.activeState === 'running' ? 'running' : 'idle',
      totalTokens: sumCounts(last?.totalTokens ?? 0, active ? 0 : count(source.tokens) ?? 0),
      costUsd: 0, costComplete: false }); // Trace doesn't contain the session's cumulative price.
  }
  for (const route of routes) record(route, false);
  for (const item of array(concurrency.active).map(row)) record(item, true);
  for (const session of sessions.values()) {
    const total = cumulative?.get(nativeKeys.get(session.sessionId)!);
    if (total) Object.assign(session, total);
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId)).slice(0, 20);
}
