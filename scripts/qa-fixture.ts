import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RELAY, quotaWindowMinutes, randomId } from '@magpie-mobile/protocol';
import type { Action, LiveRouteTraceItem, MagpieStateSnapshot, RoutingRuleItem, RpcResult, UsageAggregateBucket } from '@magpie-mobile/protocol';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { HostError } from '../packages/plugin/src/hostContract';
import type { MagpieHost } from '../packages/plugin/src/hostContract';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { probeSnapshot } from './relay-probe';

const provider = 'commandcode-plan';
const models = [
  `${provider}/fixture-fast`,
  `${provider}/fixture-deep`,
  'anthropic/claude-opus-4-6',
  'anthropic/claude-sonnet-4-6',
  'openai/gpt-5.3-codex',
  'deepseek/deepseek-reasoner',
];
const createdAt = new Date().toISOString();
const time = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const usage = (calls: number): UsageAggregateBucket => ({
  calls, errors: Math.floor(calls / 15), inputTokens: calls * 1200, cacheReadTokens: calls * 840, outputTokens: calls * 120, costUsd: calls * 0.02, costComplete: true,
  byModel: [
    { model: models[0]!, calls: Math.ceil(calls * 0.5), tokens: Math.ceil(calls * 660), costUsd: calls * 0.01, costComplete: true },
    { model: models[2]!, calls: Math.floor(calls * 0.3), tokens: Math.floor(calls * 420), costUsd: calls * 0.007, costComplete: true },
    { model: models[4]!, calls: Math.max(0, calls - Math.ceil(calls * 0.5) - Math.floor(calls * 0.3)), tokens: Math.max(0, calls * 240), costUsd: calls * 0.003, costComplete: true },
  ],
  byAgent: [
    { agent: 'fixture-agent', name: '测试 Agent', calls: Math.ceil(calls * 0.55), tokens: Math.ceil(calls * 720), costUsd: calls * 0.011, costComplete: true },
    { agent: 'claude', name: 'Claude Code', calls: Math.floor(calls * 0.45), tokens: Math.floor(calls * 600), costUsd: calls * 0.009, costComplete: true },
  ],
});

export function fixtureHost(mac: MagpieStateSnapshot['macInfo'], log = (_method: string) => {}): MagpieHost {
  const state = probeSnapshot(mac, 1);
  state.quotaHistorySupported = true;
  const providerName = 'Command Code Plan';
  const account = 'fixture-primary';
  const quota: MagpieStateSnapshot['quotas'][number] = {
    providerId: provider, providerName, accountPin: account, kind: 'account', displayLabel: '演示主力号', accountHint: 'work-primary@magpie.demo', enabled: true,
    weight: 3, signInStatus: 'ok', planName: 'GOAT Pro', checkin: { enabled: true, checkedInToday: false, streakDays: 4 },
    resets: { count: 3, byWindow: true, fiveHour: 2, weekly: 1, autoSpendExpiring: false, nearestExpiresAt: time(86_400_000) },
    windows: [{ name: '5h', usedPercent: 82, resetsAt: time(3_600_000) }, { name: 'weekly', usedPercent: 44, resetsAt: time(38_000_000) }],
  };
  state.quotas = [
    quota,
    { ...structuredClone(quota), accountPin: 'fixture-secondary', displayLabel: 'backup-team@magpie.demo', accountHint: 'backup-team@magpie.demo', weight: 1, planName: 'Team', resets: undefined, checkin: { enabled: true, checkedInToday: true, streakDays: 9 }, windows: [{ name: '5h', usedPercent: 28, resetsAt: time(5_400_000) }, { name: 'weekly', usedPercent: 19, resetsAt: time(42_000_000) }] },
    {
      providerId: 'anthropic', providerName: 'Anthropic', accountPin: 'fixture-anth-1', kind: 'account',
      displayLabel: '研发主力 Claude', accountHint: 'dev-claude@company.demo', enabled: true, weight: 2, signInStatus: 'ok', planName: 'Max 20x',
      windows: [{ name: '5h', usedPercent: 64, resetsAt: time(7_200_000) }, { name: 'weekly', usedPercent: 31, resetsAt: time(172_800_000) }],
    },
    {
      providerId: 'anthropic', providerName: 'Anthropic', accountPin: 'fixture-anth-key', kind: 'key',
      displayLabel: 'sk-an…9c1f', accountHint: 'sk-an…9c1f', enabled: true, weight: 1, signInStatus: 'ok',
      windows: [{ name: '余额', displayText: '$48.50 剩余' }],
    },
    {
      providerId: 'openai', providerName: 'OpenAI', accountPin: 'fixture-oai-1', kind: 'account',
      displayLabel: 'alice@openai.demo', accountHint: 'alice@openai.demo', enabled: true, weight: 2, signInStatus: 'ok', planName: 'Plus',
      windows: [{ name: '5h', usedPercent: 96, resetsAt: time(1_800_000), capacity: { unit: 'requests', limit: 100, remaining: 4 } }],
    },
    {
      providerId: 'openai', providerName: 'OpenAI', accountPin: 'fixture-oai-3', kind: 'account',
      displayLabel: '演示个人号', accountHint: 'personal@openai.demo', enabled: true, signInStatus: 'ok', planName: 'Plus',
      windows: [{ name: '5h', usedPercent: 25, resetsAt: time(5_400_000), capacity: { unit: 'requests', limit: 100, remaining: 75 } }],
    },
    {
      providerId: 'openai', providerName: 'OpenAI', accountPin: 'fixture-oai-2', kind: 'account',
      displayLabel: '旧测试号', accountHint: 'expired-bob@openai.demo', enabled: false, weight: 1, signInStatus: 'expired', planName: 'Plus',
      windows: [],
    },
    {
      providerId: 'deepseek', providerName: 'DeepSeek', accountPin: 'fixture-ds-key', kind: 'key',
      displayLabel: '生产备用 Key', accountHint: 'sk-ds…4e8a', enabled: true, signInStatus: 'ok',
      windows: [],
    },
  ];
  state.providers = [
    { providerId: provider, providerName, accountCount: 2, poolStrategy: 'weight', availablePoolStrategies: ['smart', 'rotate', 'weight', 'pace'], limitRestOff: false, restCapOff: false },
    { providerId: 'anthropic', providerName: 'Anthropic', accountCount: 2, poolStrategy: 'smart', availablePoolStrategies: ['smart', 'order', 'weight'], limitRestOff: true, restCapOff: false },
    { providerId: 'openai', providerName: 'OpenAI', accountCount: 3, poolStrategy: 'usage', availablePoolStrategies: ['smart', 'usage', 'rotate', 'weight'], limitRestOff: false, restCapOff: true },
    { providerId: 'deepseek', providerName: 'DeepSeek', accountCount: 1, poolStrategy: 'smart', availablePoolStrategies: ['smart'], limitRestOff: false, restCapOff: false },
  ];
  state.providerPresets = [{ id: 'fixture-key', name: '隔离测试 API', authKind: 'api_key' }, { id: provider, name: providerName, authKind: 'browser_oauth_mac_only' }];
  const agent: MagpieStateSnapshot['agents'][number] = { id: 'fixture-agent', name: '测试 Agent', installed: true, connected: true,
    currentModel: models[0]!, effort: 'medium', supportedEfforts: ['low', 'medium', 'high'], serviceTier: 'off', supportedServiceTiers: ['priority', 'ultrafast'],
    extraSlots: [{ slotId: 'subagent', label: '子代理模型', currentModel: 'same', allowSameAsMain: true, effort: 'low', supportedEfforts: ['low', 'high'] },
      { slotId: 'quiet', label: '轻量后台槽', currentModel: models[0]!, allowSameAsMain: false, supportedEfforts: [] }], availableModels: models, requiresRestart: false };
  const claudeAgent: MagpieStateSnapshot['agents'][number] = {
    id: 'claude', name: 'Claude Code', installed: true, connected: true,
    currentModel: 'anthropic/claude-opus-4-6', effort: 'high', supportedEfforts: ['low', 'medium', 'high', 'max'], serviceTier: 'priority', supportedServiceTiers: ['priority'],
    extraSlots: [
      { slotId: 'opus', label: 'Opus 槽位', currentModel: 'same', allowSameAsMain: true, effort: 'high', supportedEfforts: ['low', 'medium', 'high', 'max'] },
      { slotId: 'sonnet', label: 'Sonnet 槽位', currentModel: 'anthropic/claude-sonnet-4-6', allowSameAsMain: true, effort: 'medium', supportedEfforts: ['low', 'medium', 'high'] },
      { slotId: 'subagent', label: '子代理模型', currentModel: 'openai/gpt-5.3-codex', allowSameAsMain: true, effort: 'low', supportedEfforts: ['low', 'medium', 'high'] },
    ],
    availableModels: models, requiresRestart: false,
  };
  const cursorAgent: MagpieStateSnapshot['agents'][number] = {
    id: 'cursor', name: 'Cursor', installed: true, connected: false,
    currentModel: '', supportedEfforts: [], serviceTier: 'off', supportedServiceTiers: [],
    extraSlots: [], availableModels: models, requiresRestart: false,
  };
  const droidAgent: MagpieStateSnapshot['agents'][number] = {
    id: 'droid', name: 'Droid', installed: false, connected: false,
    currentModel: '', supportedEfforts: [], serviceTier: 'off', supportedServiceTiers: [],
    extraSlots: [], availableModels: [], requiresRestart: false,
  };
  state.agents = [agent, claudeAgent, cursorAgent, droidAgent];
  const profiles = new Map([['日常主力档', structuredClone(agent)]]);
  const syncProfiles = () => { state.profiles = Array.from(profiles, ([name, item]) => ({ name, active: JSON.stringify(item) === JSON.stringify(agent) })); };
  syncProfiles();
  state.recentSessions = [
    { sessionId: 'fixture-recent', agentId: agent.id, agentName: agent.name, projectFolder: 'qa/companion', title: '', model: models[0]!,
      activeState: 'running', updatedAt: createdAt, totalTokens: 4200, costUsd: 0.08, costComplete: true },
    { sessionId: 'fixture-recent-2', agentId: 'claude', agentName: 'Claude Code', projectFolder: 'orca/magpie-mobile', title: '', model: 'anthropic/claude-opus-4-6',
      activeState: 'idle', updatedAt: time(-420_000), totalTokens: 38400, costUsd: 0.42, costComplete: true },
  ];
  state.seatHealth = [{ restKey: 'fixture-rest', accountPin: account, providerId: provider, providerName, displayLabel: quota.displayLabel,
    accountHint: quota.accountHint, state: 'resting', reason: '429 限流', restUntil: time(240_000), canUnrest: true }];
  state.groupTemplates = [
    { kind: 'smart', title: 'smart · 难易智能分流', summary: '根据意图与上下文分配模型', ready: true },
    { kind: 'thrifty', title: 'thrifty · 省钱优先', summary: '日常轻量，长上下文走深度模型', ready: true },
    { kind: 'steady', title: 'steady · 高可用容灾', summary: '优先令当前账号池稳定服务', ready: true },
  ];
  const daily = (n: number) => Array.from({ length: n }, (_, i) => ({ date: day(i - n + 1), ...usage((i * 7) % 13 + 2) }));
  state.usage = { today: usage(4), '7d': { ...usage(47), dailyBars: daily(7) }, '30d': { ...usage(183), dailyBars: daily(30) } };
  const traces: LiveRouteTraceItem[] = [
    { routeId: 'fixture-trace', startedAt: createdAt, status: 'ok', httpStatus: 200, agentId: agent.id, agentName: agent.name,
      folder: 'qa/companion', requestedModel: models[1]!, servedProvider: provider, servedModel: models[0]!, servedAccountLabel: 'backup-team@magpie.demo', serviceTier: 'priority',
      intentMatched: '编写测试', attempts: [{ provider, accountLabel: '演示主力号 (work-primary@magpie.demo)', model: models[1]!, status: 429, reason: '限流', ms: 110 },
        { provider, accountLabel: 'backup-team@magpie.demo', model: models[0]!, status: 200, ms: 480 }], contextWindow: { usedTokens: 10000, limitTokens: 20480,
        systemTokens: 1200, toolsTokens: 1800, cachedTokens: 4800, historyTokens: 2200 }, ttftMs: 280, durationMs: 1900, inputTokens: 11200,
      outputTokens: 1200, cacheReadTokens: 8400, costUsd: 0.02, maskedCount: 2 },
    { routeId: 'fixture-trace-2', startedAt: time(-25_000), status: 'ok', httpStatus: 200, agentId: 'claude', agentName: 'Claude Code',
      folder: 'orca/magpie-mobile', requestedModel: 'anthropic/claude-opus-4-6', servedProvider: 'anthropic', servedModel: 'claude-opus-4-6',
      servedAccountLabel: '研发主力 Claude (dev-claude@company.demo)', intentMatched: '界面优化重构',
      attempts: [{ provider: 'anthropic', accountLabel: '研发主力 Claude (dev-claude@company.demo)', model: 'claude-opus-4-6', status: 200, ms: 1420 }],
      contextWindow: { usedTokens: 64000, limitTokens: 200000, systemTokens: 8200, toolsTokens: 14800, cachedTokens: 31000, historyTokens: 10000 },
      ttftMs: 340, durationMs: 1420, inputTokens: 64000, outputTokens: 1850, cacheReadTokens: 49000, costUsd: 0.09 },
    { routeId: 'fixture-trace-3', startedAt: time(-90_000), status: 'error', httpStatus: 429, agentId: 'claude', agentName: 'Claude Code',
      folder: 'orca/magpie-mobile', requestedModel: 'openai/gpt-5.3-codex', servedProvider: 'openai', servedModel: 'gpt-5.3-codex',
      servedAccountLabel: 'alice@openai.demo',
      attempts: [{ provider: 'openai', accountLabel: 'alice@openai.demo', model: 'gpt-5.3-codex', status: 429, reason: '额度用尽', ms: 210 }],
      ttftMs: undefined, durationMs: 210, inputTokens: 8400, outputTokens: 0 },
  ];

  const findAccount = (pin: string) => {
    const found = state.quotas.find((q) => q.accountPin === pin);
    if (!found) throw new HostError('NOT_FOUND', '没有这个测试账号');
    return found;
  };
  const findGroup = (id: string) => {
    const found = state.routingGroups.find((g) => g.id === id);
    if (!found) throw new HostError('NOT_FOUND', '没有这个测试路由组');
    return found;
  };
  const findProvider = (id: string) => {
    const found = state.providers.find((p) => p.providerId === id);
    if (!found) throw new HostError('FORBIDDEN', '隔离测试没有这个供应商');
    return found;
  };
  return {
    async collect(info, revision) { return structuredClone({ ...state, macInfo: info, revision, capturedAt: new Date().toISOString() }); },
    async traces() { return { inFlightCount: 0, items: structuredClone(traces) }; },
    async execute(action: Action): Promise<RpcResult> {
      log(action.method); // fixture logs intent names only, not parameters or response bodies
      switch (action.method) {
        case 'agent.setModel': {
          const { agentId, slotId, model } = action.params;
          if (model && model !== 'same' && !models.includes(model)) throw new HostError('FORBIDDEN', '不是隔离测试模型');
          const targetAgent = state.agents.find(a => a.id === agentId) ?? agent;
          const slot = targetAgent.extraSlots.find((slot) => slot.slotId === slotId);
          if (slot) slot.currentModel = model; else targetAgent.currentModel = model;
          syncProfiles(); break;
        }
        case 'agent.setEffort': {
          const targetAgent = state.agents.find(a => a.id === action.params.agentId) ?? agent;
          const slot = targetAgent.extraSlots.find((slot) => slot.slotId === action.params.slotId);
          if (slot) slot.effort = action.params.effort; else targetAgent.effort = action.params.effort;
          syncProfiles(); break;
        }
        case 'agent.setServiceTier': {
          const targetAgent = state.agents.find(a => a.id === action.params.agentId) ?? agent;
          targetAgent.serviceTier = action.params.tier; syncProfiles(); break;
        }
        case 'profile.saveCurrent': profiles.set(action.params.name, structuredClone(agent)); syncProfiles(); break;
        case 'profile.apply': {
          const profile = profiles.get(action.params.name);
          if (!profile) throw new HostError('NOT_FOUND', '没有这个测试配置');
          Object.assign(agent, structuredClone(profile)); syncProfiles(); break;
        }
        case 'profile.delete': profiles.delete(action.params.name); syncProfiles(); break;
        case 'seat.unrest': state.seatHealth = state.seatHealth.filter((seat) => seat.restKey !== action.params.restKey); break;
        case 'group.create': {
          const { name, kind } = action.params;
          const rules: RoutingRuleItem[] = kind === 'blank' ? [] : [{ id: randomId(), enabled: true, intent: '编写测试', targetModel: models[1]! }];
          state.routingGroups.push({ id: randomId(), name: name || kind, strategy: kind === 'steady' ? 'order' : 'smart', availableStrategies: ['smart', 'order', 'rotate'],
            rules, members: [{ target: models[0]!, enabled: true }] });
          break;
        }
        case 'group.update': {
          const { groupId, members, ...fields } = action.params;
          Object.assign(findGroup(groupId), fields, { members: members.map((member) => ({ ...member,
            pinnedAccountLabel: member.pinnedAccountPin ? findAccount(member.pinnedAccountPin).displayLabel : undefined })) }); break;
        }
        case 'group.delete': state.routingGroups = state.routingGroups.filter((group) => group.id !== action.params.groupId); break;
        case 'quota.usage': {
          const { accountPin, windowIndex, windowName } = action.params;
          const q = findAccount(accountPin);
          const window = q.windows[windowIndex];
          if (!window || window.name !== windowName) throw new HostError('CONFLICT', '额度窗口已更新');
          const duration = quotaWindowMinutes(window.name);
          const start = Date.parse(window.resetsAt ?? '') - (duration ?? 0) * 60_000;
          const end = Date.now();
          const inWindow = start < end && Date.parse(window.resetsAt ?? '') > end;
          const from = inWindow ? start : end - 86_400_000;
          const bucketMinutes = (end - from) / 60_000 > 1_680 ? 360 : 30;
          const bucketMs = bucketMinutes * 60_000;
          const topics = ['magpie/客户端', 'magpie/路由', 'orca/设计'];
          const values = [3, 6, 2, 9, 5, 4];
          const date = (at: number) => new Date(at).toISOString();
          const buckets = Array.from({ length: Math.ceil((end - from) / bucketMs) }, (_, index) => ({
            startsAt: date(from + index * bucketMs), endsAt: date(Math.min(end, from + (index + 1) * bucketMs)),
            calls: values[index % values.length]!,
          }));
          const projects = topics.map(name => ({ name, calls: 0 }));
          buckets.forEach((bucket, index) => { projects[index % topics.length]!.calls += bucket.calls; });
          const recent = buckets.slice(-3).reverse().map((bucket, i) => ({ occurredAt: bucket.startsAt,
            project: topics[(buckets.length - 1 - i) % topics.length], agent: 'Codex', model: models[4]! }));
          return { quotaUsage: { scope: inWindow ? 'window' : 'recent', startsAt: date(from), endsAt: date(end), bucketMinutes,
            partial: false, calls: buckets.reduce((total, bucket) => total + bucket.calls, 0), buckets,
            projects: projects.filter(project => project.calls), recent } };
        }
        case 'quota.setAutoReset': { const q = findAccount(action.params.accountPin); if (q.resets) q.resets.autoSpendExpiring = action.params.enabled; break; }
        case 'quota.spendReset': {
          const q = findAccount(action.params.accountPin);
          if (!q.resets?.count) throw new HostError('CONFLICT', '没有剩余测试重置卡');
          const key = action.params.window === 'weekly' ? 'weekly' : action.params.window === 'team' ? 'team' : 'fiveHour';
          if (q.resets.byWindow) {
            if (!q.resets[key]) throw new HostError('CONFLICT', '此窗口没有测试重置卡');
            q.resets[key]!--;
          }
          q.resets.count--;
          const window = q.windows.find((window) => window.name === (action.params.window ?? '5h'));
          if (window) window.usedPercent = 0;
          break;
        }
        case 'account.checkin': {
          const targets = action.params.accountPin ? [findAccount(action.params.accountPin)] : state.quotas;
          for (const q of targets) if (q.checkin?.enabled && !q.checkin.checkedInToday) {
            q.checkin.checkedInToday = true; q.checkin.streakDays = (q.checkin.streakDays ?? 0) + 1;
          }
          break;
        }
        case 'quota.refresh': quota.windows[0]!.resetsAt = time(3_600_000); break;
        case 'provider.setPoolAndPolicy': {
          const { providerId, accountWeights, ...patch } = action.params;
          Object.assign(findProvider(providerId), patch);
          for (const [pin, weight] of Object.entries(accountWeights ?? {})) findAccount(pin).weight = weight;
          break;
        }
        case 'account.update': {
          const { accountPin, enabled, alias } = action.params;
          const q = findAccount(accountPin);
          if (enabled !== undefined) q.enabled = enabled;
          if (alias !== undefined) q.displayLabel = alias || '测试账号';
          break;
        }
        case 'account.test': findAccount(action.params.accountPin); return { ok: true, latencyMs: 132 };
        case 'provider.addApiKey': {
          const { presetId, alias } = action.params;
          if (presetId !== 'fixture-key') throw new HostError('FORBIDDEN', '只能添加模拟 API Key');
          const existed = state.providers.find((p) => p.providerId === presetId);
          if (existed) existed.accountCount++;
          else state.providers.push({ providerId: presetId, providerName: '隔离测试 API', accountCount: 1, poolStrategy: 'smart',
            availablePoolStrategies: ['smart'], limitRestOff: false, restCapOff: false });
          state.quotas.push({ providerId: presetId, providerName: '隔离测试 API', accountPin: randomId(), kind: 'key', displayLabel: alias || '演示 API Key',
            enabled: true, signInStatus: 'ok', windows: [] });
          break;
        }
        default: throw new HostError('BAD_REQUEST', '这不是测试宿主的业务操作');
      }
      return {};
    },
  };
}

if (import.meta.main) {
  const home = realpathSync(homedir());
  if (!home.startsWith(`${realpathSync('/tmp')}/magpie-mobile-qa.`) || (statSync(home).mode & 0o077) !== 0) {
    throw new Error('Run only in a fresh, private HOME from mktemp -d /tmp/magpie-mobile-qa.XXXXXX');
  }
  const folder = join(home, '.config', 'magpie');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const runtime = [
    { port: 45674, name: 'iOS 隔离测试 Mac' },
    { port: 45675, name: 'Android 隔离测试 Mac' },
    { port: 45676, name: '家里常驻主机 (Mock)' },
  ].map(({ port, name }) => {
    const disk = new IdentityStore(join(folder, String(port)));
    const mac = { macId: disk.current.macId, hostname: name, magpieVersion: 'QA 1.0', gatewayPort: 3425 };
    const bridge = new MobileBridge(DEFAULT_RELAY, mac, disk, fixtureHost(mac, (method) => console.log(`QA ${port} ${method}`)));
    const page = serveBindingPage(port, bridge);
    bridge.start();
    return { bridge, page };
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
    for (const { bridge, page } of runtime) { bridge.stop(); void page.stop(true); }
  });
  console.log('Synthetic QA binding pages listening on loopback TCP 45674–45676');
}
