import { randomUUID } from 'node:crypto';
import { botModelIdSchema } from '@magpie-mobile/protocol';
import { z } from 'zod';
import { HostError } from './hostContract';
import { connectRelayTarget, type DeployRelay, type RelayTarget } from './relayDeploy';
import { relayAgentIds, runRelayAgent } from './relayAgents';
import type { RelayAgent, RelayCatalog } from './relayAgents';

export const relayInstallSchema = z.strictObject({
  host: z.string().trim().min(1).max(500),
  providerId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
  model: botModelIdSchema,
  cliId: z.enum(relayAgentIds),
});
export const relayStopSchema = z.strictObject({ id: z.uuid() });

type State = 'running' | 'stopping' | 'stopped' | 'failed' | 'succeeded';
type Job = z.infer<typeof relayInstallSchema> & {
  id: string;
  cliName: string;
  providerName: string;
  modelName: string;
  state: State;
  logs: { at: number; level: 'info' | 'error'; text: string }[];
  relay?: string;
  latencyMs?: number;
};

export class RelaySetup {
  private job?: Job;
  private controller?: AbortController;

  constructor(private readonly catalog: () => Promise<RelayCatalog>, private readonly deploy: DeployRelay,
    private readonly gatewayUrl: string | (() => string), private readonly connect = connectRelayTarget, private readonly agentRun = runRelayAgent) {}

  async choices() {
    const { agents, providers } = await this.catalog();
    return { clis: agents.map(({ id, name }) => ({ id, name })), providers };
  }
  status() { return this.job; }

  async start(input: z.infer<typeof relayInstallSchema>) {
    const { agents, providers } = await this.catalog();
    if (this.controller) throw new HostError('CONFLICT', '当前已有安装任务，请等待或终止安装');
    const agent = agents.find(candidate => candidate.id === input.cliId);
    if (!agent) throw new HostError('FORBIDDEN', '所选本地 CLI 不可用，请重新选择');
    const provider = providers.find(candidate => candidate.id === input.providerId);
    const model = provider?.models.find(candidate => candidate.id === input.model);
    if (!provider || !model) throw new HostError('BAD_REQUEST', '所选模型在该供应商下不可用，请重新选择');
    const controller = new AbortController();
    const job: Job = { ...input, id: randomUUID(), cliName: agent.name, providerName: provider.name,
      modelName: model.name, state: 'running', logs: [] };
    this.job = job;
    this.controller = controller;
    void this.install(job, agent, controller.signal);
    return job;
  }

  stop(id: string) {
    if (this.job?.id !== id) throw new HostError('NOT_FOUND', '安装任务已不存在');
    this.shutdown();
    return this.job;
  }

  shutdown() {
    if (this.job?.state !== 'running' || !this.controller) return;
    this.job.state = 'stopping';
    this.job.logs.push({ at: Date.now(), level: 'info', text: '正在终止安装…' });
    this.controller.abort();
  }

  private async install(job: Job, agent: RelayAgent, signal: AbortSignal) {
    const log = (text: string, level: 'info' | 'error' = 'info') => {
      job.logs.push({ at: Date.now(), level, text });
    };
    const agentController = new AbortController();
    let agentTask: Promise<void> | undefined;
    let finalState: State = 'failed';
    try {
      signal.throwIfAborted();
      log(`正在启动 ${agent.name}，使用 ${job.providerName} 的 ${job.modelName}`);
      const agentSignal = AbortSignal.any([agentController.signal, signal]);
      const request = Promise.withResolvers<{ target: RelayTarget; host: string }>();
      let connecting = false;
      let claimed = false;
      let lastConnectionError: HostError | undefined;
      const gatewayUrl = typeof this.gatewayUrl === 'string' ? this.gatewayUrl : this.gatewayUrl();
      agentTask = this.agentRun(agent, job.model, gatewayUrl, job.host, async target => {
        agentSignal.throwIfAborted();
        if (connecting || claimed) throw new HostError('CONFLICT', '已有连接正在处理');
        // The model may choose how to connect, but the user names the SSH destination.
        const host = target.sshHost.replace(/^\[|\]$/g, '').replace(/\.$/, '');
        const literal = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const suffix = host.includes(':') ? '' : '|:\\d+\\b';
        if (!host || !new RegExp(`(^|[^a-z0-9_.:%-])${literal}(?=$|[^a-z0-9_.:%-]|\\.(?![a-z0-9_.-])${suffix})`, 'i').test(job.host)) {
          throw new HostError('BAD_REQUEST', '请使用连接说明里明确给出的 SSH 主机或别名');
        }
        connecting = true;
        log(`正在按 ${agent.name} 选择的 SSH 配置连接`);
        try {
          const endpoint = await this.connect(target, agentSignal);
          agentSignal.throwIfAborted();
          claimed = true;
          request.resolve({ target, host: endpoint });
        } catch (error) {
          if (error instanceof HostError) {
            lastConnectionError = error;
            log(error.message, 'error');
          }
          throw error;
        } finally {
          connecting = false;
        }
      }, agentSignal);
      const { target, host } = await Promise.race([request.promise, agentTask.then(() => {
        throw lastConnectionError ?? new HostError('UNAVAILABLE', `${agent.name} 未能连接服务器，请补充 SSH 主机、用户或端口后重试`);
      })]);
      signal.throwIfAborted();
      log(`${agent.name} 已调用插件的中继安装器`);
      const result = await this.deploy(target, host, signal, log);
      signal.throwIfAborted();
      job.relay = result.relay;
      job.latencyMs = result.latencyMs;
      log(`中继验证通过 · ${result.latencyMs} ms`);
      log(result.relay);
      finalState = 'succeeded';
    } catch (error) {
      if (signal.aborted) {
        log('安装任务已终止，服务器上已完成的步骤会保留');
        finalState = 'stopped';
      } else {
        log(error instanceof HostError ? error.message : '安装中继时出现错误，请检查本机 Agent 和服务器状态', 'error');
      }
    } finally {
      agentController.abort();
      await agentTask?.catch(() => {});
      job.state = finalState;
      this.controller = undefined;
    }
  }
}
