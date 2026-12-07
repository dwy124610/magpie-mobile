import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import type { ActionParams, RpcResult } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { loopbackGateway, requestJSON } from './access';
import type { HostOptions } from './access';
import { readProfiles } from './executeFiles';
import { asObject, requireUnrestricted } from './executeGateway';

type Slots = ReadonlyMap<string, string | undefined>;
const fields = (value: Record<string, string | undefined>): Slots => new Map(Object.entries(value));
// Explicit CLI field mappings, not a passthrough of the phone's slotId.
const agents = new Map<string, Slots>([
  ['codex', fields({ model: 'effort', subagent: 'subagent_effort', subagent_model: 'subagent_effort', compact_model: undefined })],
  ['claude', fields({ model: 'effort', subagent: 'subagent_effort', opus: 'opus_effort', sonnet: 'sonnet_effort', haiku: 'haiku_effort', fable: 'fable_effort', advisor: undefined })],
  ['claude-desktop', fields({ opus: undefined, sonnet: undefined, haiku: undefined, subagent_model: 'subagent_effort' })],
  ['opencode', fields({ model: 'effort', small: undefined })],
  ['pi', fields({ model: 'effort', subagent: 'subagent_effort' })],
  ['agy', fields({ model: 'effort', subagent: undefined })],
  ['commandcode', fields({ model: 'effort' })],
]);
const claudeFollows = new Set(['subagent', 'opus', 'sonnet', 'haiku', 'fable']);
const modelRef = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]*)+(?:\[1m\])?$/;
const efforts = new Set(['default', 'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto', 'on']);
// The Codex CLI setter writes the TOML value verbatim, unlike the other
// setters that validate a value. Never write aliases such as "on" or "auto".
const codexEfforts = new Set(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function cliUnavailable(): never {
  throw new HostError('UNAVAILABLE', '无法确认已安装的 Magpie 命令行和当前配置目录一致，请在 Mac 上操作');
}

function cliContext(options: HostOptions): { exe: string; env: NodeJS.ProcessEnv; home: string } {
  try {
    // exe is local host configuration (MAGPIE_EXE), never a phone value.
    // No PATH fallback or shell. Resolve symlinks the same way as appdir.
    if (!options.exe || !isAbsolute(options.exe) || !isAbsolute(options.configDir) || process.platform === 'win32') cliUnavailable();
    const exe = realpathSync(options.exe);
    if (basename(exe).toLowerCase() !== 'magpie' || !statSync(exe).isFile()) cliUnavailable();
    accessSync(exe, constants.X_OK);
    const env: NodeJS.ProcessEnv = { ...process.env };
    // The CLI is another process of the same installed host. Retain its
    // current agent-directory overrides, but do not pass the Mobile key.
    delete env.MAGPIE_MOBILE_ADMIN_KEY;
    const home = env.HOME;
    if (!home || !isAbsolute(home) || env.APPIMAGE) cliUnavailable();
    const installed = join(env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(home, '.config'), 'magpie');
    let base = dirname(exe);
    const contents = dirname(base), app = dirname(contents);
    if (basename(base) === 'MacOS' && basename(contents) === 'Contents' && extname(app).toLowerCase() === '.app') base = dirname(app);
    const data = join(base, 'data');
    const marker = statSync(join(base, '.portable'), { throwIfNoEntry: false });
    const target = realpathSync(options.configDir);
    if (!statSync(target).isDirectory()) cliUnavailable();
    if (marker && !marker.isDirectory()) {
      if (realpathSync(data) !== target) cliUnavailable();
    } else {
      // An unmarked sibling data folder can be either portable or ignored,
      // depending on shared folders and existing files. Refuse ambiguity.
      if (realpathSync(installed) !== target || statSync(data, { throwIfNoEntry: false })?.isDirectory() && realpathSync(data) !== target) cliUnavailable();
    }
    const gateway = new URL(loopbackGateway(options.gatewayUrl));
    if (gateway.protocol !== 'http:') cliUnavailable();
    env.MAGPIE_ADDR = `${gateway.hostname}:${gateway.port || '80'}`;
    return { exe, env, home };
  } catch (error) {
    if (error instanceof HostError) throw error;
    return cliUnavailable();
  }
}

async function runCLI(options: HostOptions, args: string[], failure: string, json = false): Promise<unknown> {
  const { exe, env, home } = cliContext(options);
  let stdout = '';
  try {
    const child = Bun.spawn([exe, ...args], {
      cwd: home, env, stdin: 'ignore', stderr: 'ignore', stdout: json ? 'pipe' : 'ignore',
      timeout: json ? 125_000 : 25_000, killSignal: 'SIGKILL',
    });
    if (child.stdout instanceof ReadableStream) {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 1024 * 1024) { child.kill('SIGKILL'); await child.exited; throw new Error(); }
          stdout += decoder.decode(chunk.value, { stream: true });
        }
        stdout += decoder.decode();
      } finally { reader.releaseLock(); }
    }
    if (await child.exited !== 0) throw new Error();
    return json ? JSON.parse(stdout) : undefined;
  } catch {
    // Native output can include account identities, file paths and vendor
    // responses. Do not log or return it, including on partial failures.
    throw new HostError('HOST_ERROR', failure);
  }
}

function agentField(agentId: string, slotId: string | undefined): { slot: string; effort?: string } {
  const slots = agents.get(agentId);
  const slot = slotId ?? 'model';
  if (!slots?.has(slot)) throw new HostError('UNAVAILABLE', '本机未确认此 Agent 的模型槽位可从手机修改');
  return { slot, effort: slots.get(slot) };
}

async function callSettingsTool(options: HostOptions, name: 'get_config' | 'set_agent_model', args: Record<string, string>) {
  const reply = asObject(await requestJSON(options, '/mcp/magpie/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }));
  const result = asObject(reply?.result);
  const part = Array.isArray(result?.content) && result.content.length === 1 ? asObject(result.content[0]) : undefined;
  if (reply?.jsonrpc !== '2.0' || reply.id !== 1 || reply.error || result?.isError === true ||
      part?.type !== 'text' || typeof part.text !== 'string') {
    throw new HostError('HOST_ERROR', '本机 Magpie 未确认 Agent 设置，请刷新检查');
  }
  try { return asObject(JSON.parse(part.text)); }
  catch { throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法核对的 Agent 设置'); }
}

async function setAgentFieldThroughGateway(options: HostOptions, agent: string, field: string, value: string) {
  let config: Awaited<ReturnType<typeof callSettingsTool>>;
  try { config = await callSettingsTool(options, 'get_config', {}); }
  catch (error) {
    if (error instanceof HostError && error.code === 'NOT_FOUND') return false;
    throw error;
  }
  if (!Array.isArray(config?.agents)) throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法核对的 Agent 列表');
  const match = config.agents.map(asObject).find(row => row?.id === agent);
  // The settings tool can change eligible fields of already connected agents.
  if (match?.wired !== true || !Array.isArray(match.fields) ||
      !match.fields.map(asObject).some(row => row?.key === field && row.settable === true)) return false;
  const changed = await callSettingsTool(options, 'set_agent_model', { agent, field, value });
  if (changed?.agent !== agent || changed.field !== field || typeof changed.now !== 'string') {
    throw new HostError('HOST_ERROR', '本机 Magpie 未确认 Agent 设置，请刷新检查');
  }
  return true;
}

export async function executeAgentModel(options: HostOptions, { agentId, slotId, model }: ActionParams<'agent.setModel'>): Promise<RpcResult> {
  requireUnrestricted(options, '修改 Agent 可能连接网关并同步其他供应商模型，无法在白名单模式安全执行');
  const { slot } = agentField(agentId, slotId);
  let args: string[];
  if (model === '') {
    // The main picker explicitly asks to disconnect and restore native
    // defaults. The same verb as a field value only clears that slot.
    args = slot === 'model' ? [agentId, 'default'] : [agentId, slot, 'default'];
  } else if (model === 'same') {
    const follows = agentId === 'codex' && slot === 'subagent_model' ? 'lead' : agentId === 'claude' && claudeFollows.has(slot) ? 'default' : undefined;
    if (!follows) throw new HostError('BAD_REQUEST', '此槽位不支持跟随主模型');
    args = [agentId, slot, follows];
  } else {
    // Agent.Spell treats a bare unknown value as an Agent-owned model,
    // which can disconnect it. The magpie/ prefix instead requires an
    // exact native choice for this field, including agent visibility.
    if (!modelRef.test(model) || model.startsWith('magpie/')) throw new HostError('BAD_REQUEST', '请从本机列表选择完整的供应商/模型 ID');
    if (await setAgentFieldThroughGateway(options, agentId, slot, model)) return {};
    args = [agentId, slot, `magpie/${model}`];
  }
  await runCLI(options, args, '本机 Magpie 未确认模型已切换，请刷新并检查该 Agent 的可用模型');
  return {};
}

export async function executeAgentEffort(options: HostOptions, { agentId, slotId, effort }: ActionParams<'agent.setEffort'>): Promise<RpcResult> {
  requireUnrestricted(options, 'Agent 命令可能同步其他供应商模型，无法在白名单模式安全执行');
  const field = agentField(agentId, slotId).effort;
  if (!field) throw new HostError('UNAVAILABLE', '本机没有此 Agent 槽位的推理档位设置');
  if (!(agentId === 'codex' ? codexEfforts : efforts).has(effort)) throw new HostError('BAD_REQUEST', '推理档位不正确');
  if (effort !== 'default' && await setAgentFieldThroughGateway(options, agentId, field, effort)) return {};
  await runCLI(options, [agentId, field, effort], '本机 Magpie 未确认推理档位已修改，请刷新并检查此模型支持的档位');
  return {};
}

export async function executeProfileCLI(options: HostOptions, operation: 'save' | 'use', { name }: ActionParams<'profile.apply'>): Promise<RpcResult> {
  requireUnrestricted(options, '预设命令涉及全局 Agent、模型列表和资料库，无法在白名单模式安全执行');
  if (name === 'help' || name.startsWith('-') || /[\p{Cc}\p{Cf}]/u.test(name) || name === options.adminKey) {
    throw new HostError('BAD_REQUEST', '预设名称不能是命令选项或包含控制字符');
  }
  const exists = Object.hasOwn(await readProfiles(options), name);
  if (operation === 'use' && !exists) throw new HostError('NOT_FOUND', '找不到要应用的预设');
  if (operation === 'save' && exists) throw new HostError('CONFLICT', '已存在同名预设，请使用其他名称');
  await runCLI(options, [operation, name], '本机 Magpie 未完成预设操作，请刷新并检查当前配置');
  if (operation === 'save' && !asObject((await readProfiles(options))[name])) {
    throw new HostError('HOST_ERROR', '未在当前配置目录确认已保存的预设');
  }
  return {};
}

export async function executeCheckin(options: HostOptions, { accountPin }: ActionParams<'account.checkin'>): Promise<RpcResult> {
  requireUnrestricted(options, '本机签到命令会遍历全部支持签到的供应商，无法在白名单模式安全执行');
  if (accountPin !== undefined) throw new HostError('UNAVAILABLE', '本机命令行只支持一键签到；指定账号请在 Mac 上签到');
  const result = await runCLI(options, ['accounts', 'checkin', '--json'], '未确认签到全部完成，请刷新配额后检查', true);
  if (!Array.isArray(result)) throw new HostError('HOST_ERROR', '本机 Magpie 返回了无法读取的签到结果');
  const outcomes = result.map((value) => asObject(value));
  const done = outcomes.filter((row) => row?.outcome === 'claimed' || row?.outcome === 'done' && row.again !== true).length;
  if (!done) throw new HostError('UNAVAILABLE', '本机没有确认完成签到的账号，请在 Mac 上检查签到状态');
  if (done !== outcomes.length) throw new HostError('HOST_ERROR', '只有部分账号确认签到，请刷新配额后检查');
  return { ok: true };
}
