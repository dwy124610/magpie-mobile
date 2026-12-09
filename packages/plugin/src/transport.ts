import { chmodSync, lstatSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RELAY, isLanIPv4, macIdForKey, normalizeRelay, randomSecret, relayControlSchema, relayHttp, relayKeyFailure, relayKeySchema, relayTransport, signRelayChallenge, signingPublicKey, transportKindSchema } from '@magpie-mobile/protocol';
import type { TransportInfo } from '@magpie-mobile/protocol';
import { startRelay } from '@magpie-mobile/relay';
import { z } from 'zod';
import { atomicWrite } from './atomic';
import { HostError } from './hostContract';

const defaultLanPort = 18787;
const port = z.number().int().min(1024).max(65535);
const vpsUrl = z.string().trim().min(1).max(512);
const lanHost = z.string().refine(isLanIPv4);
const configSchema = z.strictObject({
  v: z.literal(1), mode: transportKindSchema, lanPort: port,
  officialKey: relayKeySchema.optional(), vpsUrl: vpsUrl.optional(), lanHost: lanHost.optional(),
}).refine(config => config.mode === 'lan' ? !!config.lanHost : config.mode !== 'vps' || !!config.vpsUrl);
type Config = z.infer<typeof configSchema>;
export const transportDraftSchema = z.strictObject({
  mode: transportKindSchema,
  officialKey: z.union([z.literal(''), relayKeySchema]).optional(),
  vpsUrl: vpsUrl.optional(), lanHost: lanHost.optional(), lanPort: port.optional(),
  confirmed: z.boolean().optional(),
});
export type TransportDraft = z.infer<typeof transportDraftSchema>;
export type TransportRoute = TransportInfo & { pairRelay: string; connectRelay: string; embeddedPort?: number };
export const lanUnavailable = '请选择 Mac 当前的局域网 IPv4 地址';
export const officialKeyIssues = {
  key_required: '官方中继需要 KEY，请在下方填写',
  key_invalid: 'KEY 无效，请向发布者重新领取',
  key_revoked: 'KEY 无效，请向发布者重新领取',
  quota_exceeded: '流量已用尽，官方中继已停止转发',
};

export function verifyOfficialKey(relay: string, key: string, proxy?: string) {
  return new Promise<void>((resolve, reject) => {
    // A fresh identity verifies the KEY without replacing this Mac's live room.
    const signingKey = randomSecret();
    const publicKey = signingPublicKey(signingKey);
    const macId = macIdForKey(publicKey);
    const RelaySocket = WebSocket as typeof WebSocket & { new (url: string, options: Bun.WebSocketOptions): WebSocket };
    const endpoint = `${relay}/ws/mac/${macId}`;
    const socket = proxy && endpoint.startsWith('wss:') ? new RelaySocket(endpoint, { proxy }) : new RelaySocket(endpoint);
    let sentKey = false;
    let done = false;
    const finish = (error?: HostError) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new HostError('UNAVAILABLE', '官方 KEY 验证超时，请稍后重试')), 5_000);
    socket.onmessage = ({ data }) => {
      if (done || typeof data !== 'string') return;
      let message: unknown;
      try { message = JSON.parse(data); } catch { return; }
      const parsed = relayControlSchema.safeParse(message);
      if (!parsed.success) return;
      const control = parsed.data;
      if (control.type === 'relay.challenge') {
        socket.send(JSON.stringify({ type: 'mac.authenticate', publicKey, signature: signRelayChallenge(signingKey, macId, control.nonce) }));
      } else if (control.type === 'relay.keyRequired') {
        sentKey = true;
        socket.send(JSON.stringify({ type: 'relay.useKey', key }));
      } else if (control.type === 'relay.authenticated') {
        finish(sentKey ? undefined : new HostError('UNAVAILABLE', '官方中继未启用 KEY 校验，请联系发布者'));
      }
    };
    socket.onclose = ({ code }) => {
      const failure = relayKeyFailure(code);
      finish(new HostError(failure ? 'BAD_REQUEST' : 'UNAVAILABLE', failure ? officialKeyIssues[failure] : '无法验证官方 KEY，请检查网络后重试'));
    };
    socket.onerror = () => finish(new HostError('UNAVAILABLE', '无法验证官方 KEY，请检查网络后重试'));
  });
}

export function lanHosts(): string[] {
  return [...new Set(Object.values(networkInterfaces()).flatMap(items =>
    (items ?? []).filter(item => !item.internal && item.family === 'IPv4' && isLanIPv4(item.address)).map(item => item.address)))];
}

export function startLanRelay(port: number) {
  try { return startRelay({ hostname: '0.0.0.0', port }); }
  catch { throw new HostError('CONFLICT', '无法启动局域网中继，请检查监听端口是否已被占用'); }
}

function normalizeVps(value: string) {
  try {
    const relay = normalizeRelay(value);
    if (relay.startsWith('wss://')) return relay;
  } catch { /* Use the same validation message for malformed URLs. */ }
  throw new HostError('BAD_REQUEST', '请输入不带路径或查询参数的 wss:// 地址');
}

export async function probeVps(value: string, proxy?: string, signal?: AbortSignal) {
  const relay = normalizeVps(value);
  const started = performance.now();
  const timeout = AbortSignal.timeout(5_000);
  try {
    const response = await fetch(`${relayHttp(relay)}/health`, {
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout, redirect: 'error', proxy: proxy ?? false,
    });
    const result: unknown = await response.json();
    if (response.ok && result && typeof result === 'object' &&
      'ok' in result && result.ok === true && 'service' in result && result.service === 'magpie-mobile-relay') {
      return { relay, latencyMs: Math.round(performance.now() - started) };
    }
    throw new HostError('BAD_REQUEST', '该地址的 /health 未返回 Magpie Mobile 中继状态');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof HostError) throw error;
    const detail = error as { name?: string; code?: string };
    const message = timeout.aborted || detail.name === 'TimeoutError' ? '自建中继测活超时，请检查服务器是否在线'
      : /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/.test(detail.code ?? '') ? '自建中继 TLS 校验失败，请检查证书与域名'
      : '无法测活该地址，请确认域名、证书与 /health';
    throw new HostError('UNAVAILABLE', message);
  }
}

export class TransportSettings {
  private readonly path: string;
  private readonly legacyRelay: string;
  private config?: Config;

  constructor(folder: string, legacyRelay?: string, readonly officialRelay = DEFAULT_RELAY) {
    this.path = join(folder, 'mobile-transport.json');
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) throw new Error('Expected a regular transport config file');
      if ((stat.mode & 0o777) !== 0o600) chmodSync(this.path, 0o600);
      this.config = configSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.legacyRelay = normalizeRelay(this.config ? officialRelay : legacyRelay || officialRelay);
  }

  get hasSelection() { return this.config !== undefined; }

  get officialKey() { return this.config?.officialKey; }

  get preferences(): Config {
    if (this.config) return this.config;
    const { kind, host } = this.resolve();
    return { v: 1, mode: kind, lanPort: defaultLanPort,
      vpsUrl: kind === 'vps' ? this.legacyRelay : undefined, lanHost: isLanIPv4(host) ? host : undefined };
  }

  resolve(config = this.config): TransportRoute {
    const mode = config?.mode;
    if (config?.mode === 'lan') {
      const host = config.lanHost!;
      return { kind: 'lan', host, connectRelay: `ws://127.0.0.1:${config.lanPort}`,
        pairRelay: `ws://${host}:${config.lanPort}`, embeddedPort: config.lanPort };
    }
    const relay = mode === 'official' ? this.officialRelay : config?.mode === 'vps' ? normalizeVps(config.vpsUrl!) : this.legacyRelay;
    return { ...relayTransport(relay, this.officialRelay), pairRelay: relay, connectRelay: relay };
  }

  draft(input: TransportDraft): Config {
    const next = { ...this.preferences, mode: input.mode };
    if (input.mode === 'official') {
      if (input.officialKey) next.officialKey = input.officialKey;
      if (!next.officialKey) throw new HostError('BAD_REQUEST', officialKeyIssues.key_required);
    }
    if (input.mode === 'vps') {
      next.vpsUrl = normalizeVps(input.vpsUrl ?? '');
      if (next.vpsUrl === this.officialRelay) throw new HostError('BAD_REQUEST', '此地址为官方中继，请选择官方服务器');
    }
    if (input.mode === 'lan') {
      const available = lanHosts();
      next.lanHost = input.lanHost ?? available[0];
      next.lanPort = input.lanPort ?? defaultLanPort;
      if (!next.lanHost || !available.includes(next.lanHost)) throw new HostError('BAD_REQUEST', lanUnavailable);
    }
    return next;
  }

  save(config: Config) {
    if (this.config && JSON.stringify(this.config) === JSON.stringify(config)) return;
    configSchema.parse(config);
    atomicWrite(this.path, `${JSON.stringify(config)}\n`);
    this.config = config;
  }
}
