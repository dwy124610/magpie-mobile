import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RELAY, randomId } from '@magpie-mobile/protocol';
import type { Action, LiveRouteTraceItem, MagpieStateSnapshot, RoutingRuleItem, RpcResult, UsageAggregateBucket } from '@magpie-mobile/protocol';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { HostError } from '../packages/plugin/src/hostContract';
import type { MagpieHost } from '../packages/plugin/src/hostContract';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { probeSnapshot } from './relay-probe';

const provider = 'commandcode-plan';
const models = [`${provider}/fixture-fast`, `${provider}/fixture-deep`];
const createdAt = new Date().toISOString();
const time = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const usage = (calls: number): UsageAggregateBucket => ({
  calls, errors: 0, inputTokens: calls * 1200, cacheReadTokens: calls * 840, outputTokens: calls * 120, costUsd: calls * 0.02, costComplete: true,
  byModel: [{ model: models[0]!, calls, tokens: calls * 1320, costUsd: calls * 0.02, costComplete: true }],
  byAgent: [{ agent: 'fixture-agent', name: '测试 Agent', calls, tokens: calls * 1320, costUsd: calls * 0.02, costComplete: true }],
});

export function fixtureHost(mac: MagpieStateSnapshot['macInfo'], log = (_method: string) => {}): MagpieHost {
  const state = probeSnapshot(mac, 1);
  const providerName = 'Command Code Plan';
  const account = 'fixture-primary';
  const quota: MagpieStateSnapshot['quotas'][number] = {
    providerId: provider, providerName, accountPin: account, kind: 'account', displayLabel: '演示主力号', enabled: true,
    weight: 2, signInStatus: 'ok', planName: '隔离测试订阅', checkin: { enabled: true, checkedInToday: false, streakDays: 4 },
    resets: { count: 3, byWindow: true, fiveHour: 2, weekly: 1, autoSpendExpiring: false, nearestExpiresAt: time(86_400_000) },
    windows: [{ name: '5h', usedPercent: 82, resetsAt: time(3_600_000) }, { name: 'weekly', usedPercent: 44, resetsAt: time(38_000_000) }],
  };
  state.quotas = [quota, { ...structuredClone(quota), accountPin: 'fixture-secondary', displayLabel: '演示备用号', weight: 1, resets: undefined, checkin: undefined }];
  state.providers = [{ providerId: provider, providerName, accountCount: 2, poolStrategy: 'smart', availablePoolStrategies: ['smart', 'rotate', 'weight'], limitRestOff: false, restCapOff: false }];
  state.providerPresets = [{ id: 'fixture-key', name: '隔离测试 API', authKind: 'api_key' }, { id: provider, name: providerName, authKind: 'browser_oauth_mac_only' }];
  const agent: MagpieStateSnapshot['agents'][number] = { id: 'fixture-agent', name: '测试 Agent', installed: true, connected: true,
    currentModel: models[0]!, effort: 'medium', supportedEfforts: ['low', 'medium', 'high'], serviceTier: 'off', supportedServiceTiers: ['priority', 'ultrafast'],
    extraSlots: [{ slotId: 'subagent', label: '子代理模型', currentModel: 'same', allowSameAsMain: true, effort: 'low', supportedEfforts: ['low', 'high'] },
      { slotId: 'quiet', label: '轻量后台槽', currentModel: models[0]!, allowSameAsMain: false, supportedEfforts: [] }], availableModels: models, requiresRestart: false };
  state.agents = [agent];
  const profiles = new Map([['日常主力档', structuredClone(agent)]]);
  const syncProfiles = () => { state.profiles = Array.from(profiles, ([name, item]) => ({ name, active: JSON.stringify(item) === JSON.stringify(agent) })); };
  syncProfiles();
  state.recentSessions = [{ sessionId: 'fixture-recent', agentId: agent.id, agentName: agent.name, projectFolder: 'qa/companion', title: '', model: models[0]!,
    activeState: 'running', updatedAt: createdAt, totalTokens: 4200, costUsd: 0.08, costComplete: true }];
  state.seatHealth = [{ restKey: 'fixture-rest', accountPin: account, providerId: provider, providerName, displayLabel: quota.displayLabel,
    state: 'resting', reason: '429 限流', restUntil: time(240_000), canUnrest: true }];
  state.groupTemplates = [
    { kind: 'smart', title: 'smart · 难易智能分流', summary: '根据意图与上下文分配模型', ready: true },
    { kind: 'thrifty', title: 'thrifty · 省钱优先', summary: '日常轻量，长上下文走深度模型', ready: true },
    { kind: 'steady', title: 'steady · 高可用容灾', summary: '优先令当前账号池稳定服务', ready: true },
  ];
  const daily = (n: number) => Array.from({ length: n }, (_, i) => ({ date: day(i - n + 1), ...usage((i * 7) % 13 + 2) }));
  state.usage = { today: usage(4), '7d': { ...usage(47), dailyBars: daily(7) }, '30d': { ...usage(183), dailyBars: daily(30) } };
  const traces: LiveRouteTraceItem[] = [{ routeId: 'fixture-trace', startedAt: createdAt, status: 'ok', httpStatus: 200, agentId: agent.id, agentName: agent.name,
    folder: 'qa/companion', requestedModel: models[1]!, servedProvider: provider, servedModel: models[0]!, servedAccountLabel: '演示备用号', serviceTier: 'priority',
    intentMatched: '编写测试', attempts: [{ provider, accountLabel: quota.displayLabel, model: models[1]!, status: 429, reason: '限流', ms: 110 },
      { provider, accountLabel: '演示备用号', model: models[0]!, status: 200, ms: 480 }], contextWindow: { usedTokens: 10000, limitTokens: 20480,
      systemTokens: 1200, toolsTokens: 1800, cachedTokens: 4800, historyTokens: 2200 }, ttftMs: 280, durationMs: 1900, inputTokens: 11200,
    outputTokens: 1200, cacheReadTokens: 8400, costUsd: 0.02, maskedCount: 2 }];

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
          const { slotId, model } = action.params;
          if (model && model !== 'same' && !models.includes(model)) throw new HostError('FORBIDDEN', '不是隔离测试模型');
          const slot = agent.extraSlots.find((slot) => slot.slotId === slotId);
          if (slot) slot.currentModel = model; else agent.currentModel = model;
          syncProfiles(); break;
        }
        case 'agent.setEffort': {
          const slot = agent.extraSlots.find((slot) => slot.slotId === action.params.slotId);
          if (slot) slot.effort = action.params.effort; else agent.effort = action.params.effort;
          syncProfiles(); break;
        }
        case 'agent.setServiceTier': agent.serviceTier = action.params.tier; syncProfiles(); break;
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
