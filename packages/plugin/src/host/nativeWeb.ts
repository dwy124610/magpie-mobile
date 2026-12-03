import type { ActionParams, RpcResult } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import type { HostOptions } from './access';
import { readAccounts, readJSON, requestJSON, loopbackGateway } from './access';
import { Accounts } from './collectAccounts';
import { array, count, ref, row, serviceTier, str } from './collectSafe';
import type { Row } from './collectSafe';
import { agentServiceTier, fieldsOptions } from './collectState';
import { collectRestingSeats } from './collectTrace';
import { nativeField, requireProvider, requireUnrestricted } from './executeGateway';

type Page = { origin: string; key: string; port: number };
const accountPaths = ['/login/on', '/login/off', '/keys/on', '/keys/off', '/keys/rename', '/provider/accountname'] as const;
const pagePaths = new Set(['/api/state', '/api/providers', '/api/agent-fast', '/api/gateway/trace', '/api/gateway/unrest',
  '/api/settings/codex-service-tier', ...accountPaths.map(path => `/api${path}`)]);
function unavailable(): never { throw new HostError('UNAVAILABLE', '请在 Mac 的 Magpie 设置中开启本机浏览器访问，或配置本机 Web 服务地址与密钥'); }

async function pageOf(options: HostOptions): Promise<Page | undefined> {
  if (options.allowedProvider !== undefined) return;
  let address = options.webUrl;
  let key = options.webKey;
  if (address === undefined && key === undefined) {
    const saved = row(await readJSON(options, 'web-page.json'));
    const mode = nativeField(saved, 'mode');
    if (mode === undefined || mode === '') return;
    if (mode !== 'local' && mode !== 'lan') unavailable();
    const port = nativeField(saved, 'port') || 3430;
    if (!Number.isInteger(port) || Number(port) < 1024 || Number(port) > 65535) unavailable();
    address = `http://127.0.0.1:${port}`;
    key = str(nativeField(saved, 'key'));
  }
  if (!address || !key || !/^[A-Za-z0-9._~-]{16,4096}$/.test(key)) unavailable();
  const origin = loopbackGateway(address);
  const port = Number(new URL(origin).port) || (origin.startsWith('https:') ? 443 : 80);
  return { origin, port, key };
}

export async function nativeWebConfigured(options: HostOptions): Promise<boolean> { return !!await pageOf(options); }

async function requestPage(options: HostOptions, page: Page, path: string, body?: Row, signal?: AbortSignal): Promise<Row> {
  if (!pagePaths.has(path)) throw new HostError('BAD_REQUEST', '本机页面接口不受移动端支持');
  const headers = { Cookie: `magpie_web_${page.port}=${page.key}` };
  const reply = row(await requestJSON({ ...options, gatewayUrl: page.origin }, path, body === undefined ? { headers } : {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  }));
  if (reply.error || reply.fileError) throw new HostError('HOST_ERROR', '本机 Magpie 未确认此操作，请刷新检查');
  return reply;
}

async function activePage(options: HostOptions): Promise<{ page: Page; providers: Row }> {
  requireUnrestricted(options, '本机页面接口可能发现其他供应商，无法在白名单模式安全执行');
  const page = await pageOf(options) ?? unavailable();
  const gateway = row(await readJSON(options, 'gateway.json'));
  const expected = count(gateway.pid);
  if (!expected) throw new HostError('UNAVAILABLE', '无法确认本机正在提供网关服务的 Magpie 进程');
  const [live, providers] = await Promise.all([
    requestJSON(options, '/v1/magpie/trace').then(row), requestPage(options, page, '/api/providers'),
  ]);
  // Web traces have no top-level pid; mine there also includes forwarded
  // traces. Only providers.gateway.mine identifies a Web process serving it.
  const owner = row(providers.gateway);
  if (owner.mine !== true || owner.running !== true || owner.url !== loopbackGateway(options.gatewayUrl) || count(live.pid) !== expected) {
    throw new HostError('CONFLICT', '本机页面与当前 Magpie 网关不一致，请在 Mac 上检查');
  }
  return { page, providers };
}

export async function openWebAccountEditor(options: HostOptions) {
  const { page, providers } = await activePage(options);
  return {
    state: providers,
    post: (path: typeof accountPaths[number], body: Row) => requestPage(options, page, `/api${path}`, body, AbortSignal.timeout(25_000)),
  };
}

export async function executeAgentServiceTier(options: HostOptions, { agentId, tier }: ActionParams<'agent.setServiceTier'>): Promise<RpcResult> {
  const { page } = await activePage(options);
  // Fresh native fields, including interned option lists. A cached GUI catalog
  // cannot authorize a write after the selected model or its capabilities change.
  const state = await requestPage(options, page, '/api/state');
  if (state.last === true) throw new HostError('UNAVAILABLE', '本机页面尚未提供当前 Agent 状态');
  const matches = array(state.agents).map(row).filter(agent => agent.id === agentId);
  const field = array(matches.length === 1 ? matches[0]!.fields : []).map(row).find(field => field.key === 'model');
  if (!field) throw new HostError('UNAVAILABLE', '本机没有此 Agent 的主模型设置');
  const option = fieldsOptions(field, state).find(option => option.value === field.value);
  const model = ref(option?.ref);
  const fastFor = option?.fastFor === '*' ? agentId : ref(option?.fastFor);
  if (!model || !option || fastFor !== agentId || tier === 'ultrafast' && option.ultraOk !== true && option.canUltra !== true) {
    throw new HostError('UNAVAILABLE', '当前模型没有此 Agent 可用的加速档位，请在 Mac 上检查');
  }
  requireProvider(options, model.split('/')[0]!);
  const settings = row(state.settings);
  if (tier === 'off' && serviceTier(row(settings.modelTiers)[model])) {
    throw new HostError('UNAVAILABLE', '当前模型启用了全局加速，请先在 Mac 的模型设置中关闭');
  }
  const fast = tier !== 'off', ultra = tier === 'ultrafast';
  const result = await requestPage(options, page, '/api/agent-fast', { for: fastFor, ref: model, fast, ultra });
  if (result.fast !== fast || result.ultra !== ultra) throw new HostError('HOST_ERROR', '未确认本机 Magpie 已保存加速档位');
  const forced = str(settings.codexServiceTier);
  if (agentId === 'codex' && ['default', 'priority', 'ultrafast'].includes(forced)) {
    const wanted = tier === 'off' ? 'default' : tier;
    await requestPage(options, page, '/api/settings/codex-service-tier', { tier: wanted });
    const saved = row(await readJSON(options, 'settings.json'));
    if (nativeField(saved, 'codexServiceTier') !== wanted || agentServiceTier(saved, agentId, model) !== tier) {
      throw new HostError('HOST_ERROR', '未确认本机 Magpie 已保存加速档位');
    }
  }
  return {};
}

export async function executeSeatUnrest(options: HostOptions, { restKey }: ActionParams<'seat.unrest'>): Promise<RpcResult> {
  requireUnrestricted(options, '本机席位恢复接口无法在白名单模式安全执行');
  if (!/^[A-Za-z0-9_-]{43}$/.test(restKey)) throw new HostError('NOT_FOUND', '找不到此席位，请刷新状态');
  const { page } = await activePage(options);
  const trace = await requestPage(options, page, '/api/gateway/trace');
  if (!Array.isArray(trace.routes)) throw new HostError('HOST_ERROR', '本机页面没有返回有效的网关状态');
  const accounts = new Accounts(await readAccounts(options), undefined, undefined);
  const match = [...collectRestingSeats(options, trace, accounts, new Date()).entries()].find(([, value]) => value.seat.restKey === restKey);
  if (!match) throw new HostError('NOT_FOUND', '此席位的冷却已结束或状态已变化，请刷新');
  requireProvider(options, match[1].seat.providerId);
  const result = await requestPage(options, page, '/api/gateway/unrest', { key: match[0] });
  if (result.lifted !== true) throw new HostError('CONFLICT', '本机未解除此席位的冷却，请刷新状态');
  return {};
}
