import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Action, BotTarget, MagpieStateSnapshot, RpcResult } from '@magpie-mobile/protocol';
import { BotUpstreamError } from '../packages/plugin/src/bot/agent';
import type { BotTrace } from '../packages/plugin/src/bot/advisor';
import { MobileBridge } from '../packages/plugin/src/bridge';
import { HostError } from '../packages/plugin/src/hostContract';
import type { BotHost, MagpieHost } from '../packages/plugin/src/hostContract';
import { IdentityStore } from '../packages/plugin/src/identity';
import { serveBindingPage } from '../packages/plugin/src/page';
import { startRelay } from '../packages/relay/src/server';
import { probeSnapshot } from './relay-probe';

export const FIXTURE_PROVIDER = 'commandcode-plan';
export const FIXTURE_PRIMARY = `${FIXTURE_PROVIDER}/fixture-main`;
export const FIXTURE_BACKUP = `${FIXTURE_PROVIDER}/fixture-backup`;
export const fixtureMac = { macId: 'fixture-magpie-mobile-mac-001', hostname: 'Magpie Bot 沙盒', magpieVersion: 'Fixture', gatewayPort: 3425 };
type Mode = 'normal' | 'all429' | 'primary503' | 'primaryTimeout';
type Options = { now?: () => number; mode?: Mode; allowedProvider?: string; mac?: MagpieStateSnapshot['macInfo'] };

export function botFixture(options: Options = {}) {
  const now = options.now ?? Date.now;
  const time = (offset: number) => new Date(now() + offset).toISOString();
  const state = probeSnapshot(options.mac ?? fixtureMac, 1);
  const actions: Action[] = [];
  const prompts: Array<{ target: BotTarget; body: object }> = [];
  const control = { mode: options.mode ?? 'normal', businessDown: true };
  const provider = { providerId: FIXTURE_PROVIDER, providerName: 'Command Code Plan' };
  state.allowedProvider = options.allowedProvider;
  state.canUpdateAccounts = !options.allowedProvider;
  state.quotas = [
    { ...provider, accountPin: 'seat-a', kind: 'account', displayLabel: '主力号 A', accountHint: 'synthetic-a@example.test',
      enabled: true, signInStatus: 'ok', weight: 2, windows: [{ name: 'weekly', usedPercent: 92, resetsAt: time(24 * 60 * 60_000) }],
      checkin: { enabled: true, checkedInToday: false, lastMessage: '上次签到失败' } },
    { ...provider, accountPin: 'seat-b', kind: 'account', displayLabel: '备用号 B', enabled: true, signInStatus: 'ok', weight: 1,
      windows: [{ name: '5h', usedPercent: 35, resetsAt: time(20 * 60_000) }],
      checkin: { enabled: true, checkedInToday: false },
      resets: { count: 3, fiveHour: 2, weekly: 1, byWindow: true, autoSpendExpiring: false, nearestExpiresAt: time(9 * 60 * 60_000) } },
    { ...provider, accountPin: 'seat-c', kind: 'account', displayLabel: '冷却号 C', enabled: true, signInStatus: 'ok', weight: 1,
      windows: [{ name: 'weekly', usedPercent: 5, resetsAt: time(4 * 60 * 60_000) }] },
    { ...provider, accountPin: 'seat-d', kind: 'account', displayLabel: '工作号', enabled: true, signInStatus: 'expired', windows: [] },
    { providerId: 'codex', providerName: 'Codex', accountPin: 'seat-reset', kind: 'account', displayLabel: '重置实验号',
      enabled: true, signInStatus: 'ok', windows: [], resets: { count: 3, fiveHour: 2, weekly: 1, byWindow: true, autoSpendExpiring: false, nearestExpiresAt: time(4 * 60 * 60_000) } },
  ];
  state.providers = [
    { ...provider, accountCount: 4, poolStrategy: 'smart', availablePoolStrategies: ['smart', 'order', 'weight', 'pace-drain'], limitRestOff: false, restCapOff: false },
    { providerId: 'codex', providerName: 'Codex', accountCount: 1, poolStrategy: 'smart', availablePoolStrategies: ['smart'], limitRestOff: false, restCapOff: false },
  ];
  state.seatHealth = [{ ...provider, restKey: 'rest-c', accountPin: 'seat-c', displayLabel: '冷却号 C', modelId: FIXTURE_PRIMARY, state: 'resting',
    reason: '429 限流', restUntil: time(10 * 60_000), canUnrest: !options.allowedProvider }];
  state.routingGroups = [{ id: 'qa-broken', name: '测试路由组', strategy: 'smart', availableStrategies: ['smart', 'order'],
    rules: [{ id: 'rule-one', enabled: true, hasImage: true, targetModel: FIXTURE_PRIMARY }],
    members: [{ target: FIXTURE_PRIMARY, enabled: true }] }, { id: 'qa-delete', name: '待删测试组', strategy: 'order',
    availableStrategies: ['order'], rules: [], members: [{ target: FIXTURE_PRIMARY, enabled: true }] }];
  state.groupTemplates = (['smart', 'thrifty', 'steady'] as const).map(kind => ({ kind, title: kind, summary: '隔离模板', ready: true }));
  state.profiles = [{ name: '测试 Profile', active: false }, { name: '待删 Profile', active: false }];
  state.agents = [{ id: 'opencode', name: 'OpenCode', installed: true, connected: true, currentModel: FIXTURE_PRIMARY, effort: 'low',
    serviceTier: 'off', supportedServiceTiers: ['priority'], availableModels: [FIXTURE_PRIMARY, FIXTURE_BACKUP],
    supportedEfforts: ['low', 'high'], requiresRestart: false, extraSlots: [{ slotId: 'small', label: '轻量副槽', currentModel: 'same',
      supportedEfforts: ['low', 'high'], allowSameAsMain: true }] }];
  state.usage.today = { ...state.usage.today, calls: 4, inputTokens: 1000, cacheReadTokens: 300, costUsd: 0.2, costComplete: true };

  const trace: BotTrace = { routeId: 'qa-trace', startedAt: time(-1200), status: 'ok', agentId: 'opencode', agentName: 'OpenCode',
    requestedModel: FIXTURE_PRIMARY, servedProvider: FIXTURE_PROVIDER, servedModel: FIXTURE_PRIMARY, httpStatus: 200, durationMs: 1460, ttftMs: 420,
    attempts: [{ provider: FIXTURE_PROVIDER, model: FIXTURE_PRIMARY, status: 429, reason: '限流', ms: 160 },
      { provider: FIXTURE_PROVIDER, model: FIXTURE_PRIMARY, status: 200, ms: 460 }], source: 'business' };
  const traces = [trace, { ...trace, routeId: 'qa-bot-trace', durationMs: 15000, source: 'bot' as const },
    { ...trace, routeId: 'qa-unknown', durationMs: 99000, source: undefined }];
  let totalProbe = 0;
  let collects = 0;
  const host: MagpieHost & { bot: BotHost } = {
    async collect(macInfo, revision) {
      collects++;
      const captured = structuredClone({ ...state, macInfo, revision, capturedAt: time(0) });
      if (options.allowedProvider) {
        captured.quotas = captured.quotas.filter(q => q.providerId === options.allowedProvider);
        captured.providers = captured.providers.filter(p => p.providerId === options.allowedProvider);
      }
      return captured;
    },
    async traces() { return { inFlightCount: 0, items: traces.map(({ source: _source, ...trace }) => trace) }; },
    bot: {
      capabilities: { autoReset: !options.allowedProvider, pools: !options.allowedProvider, checkin: !options.allowedProvider,
        groups: !options.allowedProvider, profiles: !options.allowedProvider, slots: !options.allowedProvider, reset: options.allowedProvider ? 'none' : 'window' },
      models() {
        return [FIXTURE_PRIMARY, FIXTURE_BACKUP].map(id => ({
          id, providerName: provider.providerName, accounts: state.quotas.filter(q => q.providerId === provider.providerId && q.enabled && (id === FIXTURE_PRIMARY || q.accountPin === 'seat-b'))
            .map(q => ({ accountPin: q.accountPin, displayLabel: q.displayLabel })),
        }));
      },
      async traces() { return traces; },
      async probe({ accountPin }): Promise<RpcResult> {
        if (options.allowedProvider) throw new HostError('UNAVAILABLE', '供应商白名单模式无法安全执行测速');
        totalProbe++;
        const start = performance.now();
        await Bun.sleep(accountPin === 'seat-b' ? 110 : 190);
        if (control.mode === 'all429') return { ok: false, errorText: '受控本机网关返回 HTTP 429' };
        return accountPin === 'seat-c' ? { ok: false, errorText: '受控本机网关返回 HTTP 503' }
          : { ok: true, latencyMs: Math.round(performance.now() - start) };
      },
      async complete(target, body, timeout, stream) {
        if (options.allowedProvider) throw new HostError('UNAVAILABLE', '供应商白名单模式无法安全执行推理');
        prompts.push({ target, body: structuredClone(body) });
        if (control.mode === 'all429') throw new BotUpstreamError('受控上游 HTTP 429', true);
        if (target.model === FIXTURE_PRIMARY && control.mode === 'primary503') throw new BotUpstreamError('受控上游 HTTP 503', true);
        if (target.model === FIXTURE_PRIMARY && control.mode === 'primaryTimeout') {
          await Bun.sleep(timeout);
          throw new BotUpstreamError('受控上游等待超时', true);
        }
        const messages = (body as { messages: Array<{ role: string; content: string; tool_call_id?: string }> }).messages;
        const ask = messages.find(message => message.role === 'user')?.content ?? '';
        const call = (name: string, args: object) => ({ choices: [{ message: { tool_calls: [
          { id: stream ? `qa-${name}` : 'fixture-call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
        ] } }] });
        if (stream) {
          const used = (name: string) => messages.some(message => message.role === 'tool' && message.tool_call_id === `qa-${name}`);
          if (used('finish_answer')) {
            const checked = messages.some(message => message.role === 'tool' && message.content?.includes('"state":"applied"'));
            stream.chunk({ choices: [{ delta: { content: checked ? '已按授权完成改配，Mac 读回一致。' : '备用号 B 的 5 小时窗口还剩 65%。' } }] });
            await Bun.sleep(260);
            stream.signal.throwIfAborted();
            stream.chunk({ choices: [{ delta: { content: '使用的是这台 Mac 的最近采样数据。' }, finish_reason: 'stop' }] });
            return;
          }
          if (/稳健|steady/i.test(ask) && !used('apply_change')) return call('apply_change', { change: 'group_strategy', value: 'order' });
          if (!used('read_quotas')) return call('read_quotas', { targets: ['a2'] });
          return call('finish_answer', {});
        }
        if (/reply with ok/i.test(ask)) return { choices: [{ message: { content: 'OK' } }] };
        if (/停用/.test(ask)) return call('apply_change', { change: 'account_enabled', target: ask.match(/\ba\d+\b/i)?.[0], value: 'false' });
        if (/稳健|steady/i.test(ask)) return call('apply_change', { change: 'group_strategy', value: 'order' });
        if (/重置卡|\bspend (?:a )?reset\b/i.test(ask)) return call('apply_change', { change: 'spend_reset', target: ask.match(/\ba\d+\b/i)?.[0] });
        if (/待删.*(?:组|r2)|(?:删除|\bdelete\b).*r2/i.test(ask)) return call('apply_change', { change: 'group_delete', target: 'r2' });
        if (/(?:删除|\bdelete\b).*f2/i.test(ask)) return call('apply_change', { change: 'profile_delete', target: 'f2' });
        if (/额度|账单/.test(ask) && !messages.some(message => message.role === 'tool')) return call('lookup', { preset: 'quotas' });
        return { choices: [{ message: { content: '已从本机读取可用信息。' } }] };
      },
    },
    async execute(action: Action) {
      if (options.allowedProvider) throw new HostError('UNAVAILABLE', '供应商白名单模式无法执行此宿主操作');
      actions.push(structuredClone(action));
      const account = (pin: string) => {
        const quota = state.quotas.find(item => item.accountPin === pin);
        if (!quota) throw new HostError('NOT_FOUND', '找不到沙盒账号');
        return quota;
      };
      switch (action.method) {
        case 'account.update': {
          const quota = account(action.params.accountPin);
          if (action.params.enabled !== undefined) quota.enabled = action.params.enabled;
          if (action.params.alias !== undefined) quota.displayLabel = action.params.alias;
          break;
        }
        case 'seat.unrest':
          state.seatHealth = state.seatHealth.filter(seat => seat.restKey !== action.params.restKey);
          break;
        case 'quota.spendReset': {
          const quota = account(action.params.accountPin);
          if (!quota.resets?.count) throw new HostError('CONFLICT', '沙盒重置卡已用完');
          const field = action.params.window === 'weekly' ? 'weekly' : 'fiveHour';
          const available = quota.resets[field] ?? 0;
          if (!available) throw new HostError('CONFLICT', '该窗口的沙盒重置卡已用完');
          quota.resets[field] = available - 1;
          quota.resets.count--;
          break;
        }
        case 'quota.setAutoReset': {
          const quota = account(action.params.accountPin);
          if (quota.resets) quota.resets.autoSpendExpiring = action.params.enabled;
          break;
        }
        case 'account.checkin':
          for (const quota of state.quotas.filter(q => q.checkin?.enabled && q.accountPin !== 'seat-a')) {
            quota.checkin!.checkedInToday = true;
          }
          throw new HostError('HOST_ERROR', '只有部分账号确认签到，请检查未完成项');
        case 'provider.setPoolAndPolicy': {
          const pool = state.providers.find(item => item.providerId === action.params.providerId)!;
          if (action.params.poolStrategy) pool.poolStrategy = action.params.poolStrategy;
          if (action.params.limitRestOff !== undefined) pool.limitRestOff = action.params.limitRestOff;
          if (action.params.restCapOff !== undefined) pool.restCapOff = action.params.restCapOff;
          for (const [pin, weight] of Object.entries(action.params.accountWeights ?? {})) account(pin).weight = weight || undefined;
          break;
        }
        case 'profile.delete':
          state.profiles = state.profiles.filter(profile => profile.name !== action.params.name);
          break;
        case 'profile.apply':
          state.profiles.forEach(profile => { profile.active = profile.name === action.params.name; });
          break;
        case 'group.delete':
          state.routingGroups = state.routingGroups.filter(group => group.id !== action.params.groupId);
          break;
        case 'group.update': {
          const group = state.routingGroups.find(group => group.id === action.params.groupId);
          if (!group) throw new HostError('NOT_FOUND', '沙盒路由组已删除');
          group.strategy = action.params.strategy;
          group.rules = action.params.rules;
          control.businessDown = group.strategy !== 'order';
          break;
        }
        case 'group.create':
          state.routingGroups.push({ id: `qa-template-${state.routingGroups.length}`, name: action.params.name ?? action.params.kind, strategy: 'order',
            rules: [], members: [{ enabled: true, target: FIXTURE_PRIMARY }], availableStrategies: ['order'] });
          break;
        case 'agent.setEffort': {
          const slot = action.params.slotId ? state.agents[0]?.extraSlots[0] : state.agents[0];
          if (slot) slot.effort = action.params.effort;
          break;
        }
        case 'agent.setModel': {
          const slot = action.params.slotId ? state.agents[0]?.extraSlots[0] : state.agents[0];
          if (slot) slot.currentModel = action.params.model;
          break;
        }
        case 'agent.setServiceTier':
          state.agents[0]!.serviceTier = action.params.tier;
          break;
        case 'quota.refresh': break;
        default: throw new HostError('UNAVAILABLE', '不支持此沙盒操作');
      }
      return { ok: true };
    },
  };
  return { host, state, traces, control, actions, prompts, stats: () => ({ collects, totalProbe }) };
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'magpie-bot-fixture-'));
  const relay = startRelay({ port: Number(process.env.MAGPIE_BOT_FIXTURE_RELAY ?? 18787) });
  const hosts = [0, 1].map((_, i) => {
    const disk = new IdentityStore(join(dir, `sandbox-${i}`));
    const mac = { ...fixtureMac, hostname: i ? 'Magpie Bot 第二台沙盒' : fixtureMac.hostname, macId: disk.current.macId };
    const fixture = botFixture({ mac, allowedProvider: process.env.MAGPIE_BOT_FIXTURE_RESTRICTED === '1' ? FIXTURE_PROVIDER : undefined });
    const bridge = new MobileBridge(`ws://127.0.0.1:${relay.port}`, mac, disk, fixture.host);
    const page = serveBindingPage(Number(process.env.MAGPIE_BOT_FIXTURE_UI ?? 45677) + i, bridge);
    bridge.start();
    return { bridge, page, fixture };
  });
  const control = Bun.serve({ hostname: '127.0.0.1', port: Number(process.env.MAGPIE_BOT_FIXTURE_CONTROL ?? 45679), async fetch(request) {
    const url = new URL(request.url);
    const index = url.searchParams.get('mac') === 'two' ? 1 : 0;
    const { bridge, fixture } = hosts[index]!;
    if (request.method === 'POST' && url.pathname === '/invite') return Response.json(await bridge.createPairing());
    if (request.method === 'GET' && url.pathname === '/state') return Response.json({ state: fixture.state, stats: fixture.stats(),
      writes: fixture.actions.map(action => action.method), prompts: fixture.prompts.length, businessDown: fixture.control.businessDown, devices: bridge.status().devices.length });
    if (request.method === 'POST' && url.pathname === '/case') {
      const data = await request.json() as { used?: number; mode?: Mode; recover?: boolean; resetB?: boolean; coolC?: boolean };
      if (typeof data.used === 'number' && data.used >= 0 && data.used <= 100) fixture.state.quotas[0]!.windows[0]!.usedPercent = data.used;
      if (data.mode && ['normal', 'all429', 'primary503', 'primaryTimeout'].includes(data.mode)) fixture.control.mode = data.mode;
      if (data.recover) fixture.state.seatHealth = [];
      if (data.resetB) fixture.state.quotas[1]!.windows[0]!.resetsAt = new Date(Date.now() + 20 * 60_000).toISOString();
      if (data.coolC) fixture.state.seatHealth = [{
        accountPin: 'seat-c', providerId: FIXTURE_PROVIDER, providerName: 'Command Code Plan', displayLabel: '冷却号 C',
        modelId: FIXTURE_PRIMARY, restKey: 'rest-c', restUntil: new Date(Date.now() + 30 * 60_000).toISOString(),
        state: 'resting', reason: '429 限流', canUnrest: true,
      }];
      return Response.json({ ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/enable') return Response.json((await bridge.requestBot({ method: 'bot.configure',
      params: { enabled: true, primaryModel: FIXTURE_PRIMARY, primaryAccountPin: 'seat-a', fallbackModel: FIXTURE_BACKUP, fallbackAccountPin: 'seat-b' } })).botState);
    return new Response(null, { status: 404 });
  } });
  console.log(`Bot fixture ready (relay ${relay.port}, UI ${hosts[0]!.page.port}, control ${control.port})`);
  const cleanup = () => {
    for (const { bridge, page } of hosts) { bridge.stop(); void page.stop(true); }
    void control.stop(true); void relay.stop(true);
    rmSync(dir, { recursive: true, force: true });
  };
  process.once('SIGTERM', cleanup); process.once('SIGINT', cleanup);
}

export const chinesePdfText = '测试附件';
export function chinesePdf() {
  const codes = Array.from(chinesePdfText, char => char.charCodeAt(0).toString(16)).join('');
  const stream = `BT /F1 18 Tf 36 740 Td <${codes}> Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [6 0 R] >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  return Buffer.from(pdf + `xref\n0 7\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
