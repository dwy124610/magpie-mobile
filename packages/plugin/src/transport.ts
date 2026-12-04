import { chmodSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DEFAULT_RELAY, isPrivateIPv4, normalizeRelay, relayTransport } from '@magpie-mobile/protocol';
import type { TransportMode, TransportStatus } from '@magpie-mobile/protocol';
import { startRelay } from '@magpie-mobile/relay/server';
import { atomicWrite } from './atomic';
import { HostError } from './hostContract';

const configSchema = z.strictObject({
  v: z.literal(1), mode: z.enum(['official', 'vps', 'lan']),
  officialKey: z.string().regex(/^[\x21-\x7e]{8,128}$/).optional(),
  vpsUrl: z.string().optional(), lanHost: z.string().optional(),
  lanPort: z.number().int().min(1024).max(65535),
});
const inputSchema = configSchema.omit({ v: true }).extend({
  officialKey: z.string().max(128).optional(), confirmed: z.boolean().optional(),
});
export type TransportConfig = z.infer<typeof configSchema>;
type Relay = ReturnType<typeof startRelay>;
type Address = { connectRelay: string; pairRelay: string };
export type TransportDraft = Address & { config: TransportConfig; changed: boolean; rebindRequired: boolean; confirmed: boolean };
type Prepared = TransportDraft & { server?: Relay; created: boolean };

export class RebindRequired extends HostError {
  constructor() { super('CONFLICT', '已绑定的手机会离线，需要重新扫描新的二维码。'); }
}

export function lanAddresses(): string[] {
  try {
    return [...new Set(Object.values(networkInterfaces()).flatMap(entries => (entries ?? [])
      .filter(entry => !entry.internal && entry.family === 'IPv4' && isPrivateIPv4(entry.address))
      .map(entry => entry.address)))];
  } catch { return []; } // Sandboxed hosts may deny interface enumeration; remote modes still work.
}

function vpsAddress(value: string): string {
  let relay: string;
  try { relay = normalizeRelay(value.trim()); }
  catch { throw new HostError('BAD_REQUEST', '请输入不带路径或查询参数的 wss:// 中继地址'); }
  if (!relay.startsWith('wss:')) throw new HostError('BAD_REQUEST', '自建服务器需要使用 wss:// 和有效 TLS 证书');
  return relay;
}

export async function probeRelay(value: string): Promise<{ ok: true; relay: string }> {
  const relay = vpsAddress(value);
  try {
    const response = await fetch(`${relay.replace(/^wss:/, 'https:')}/health`, {
      signal: AbortSignal.timeout(5_000), redirect: 'error',
    });
    const result = await response.json() as { ok?: boolean; service?: string };
    if (!response.ok || result?.ok !== true || result?.service !== 'magpie-mobile-relay') {
      throw new HostError('BAD_REQUEST', '该地址未返回 Magpie 中继服务，请检查 /health');
    }
    return { ok: true, relay };
  } catch (error) {
    if (error instanceof HostError) throw error;
    if (error instanceof Error && /timeout|aborted/i.test(`${error.name} ${error.message}`)) {
      throw new HostError('UNAVAILABLE', '测活超时，请确认自建服务器在线后重试');
    }
    if (error instanceof Error && /cert|tls|ssl/i.test(error.message)) {
      throw new HostError('UNAVAILABLE', '无法验证 TLS 证书，请检查服务器的证书与域名');
    }
    throw new HostError('UNAVAILABLE', '无法测活该地址，请确认域名、证书与 /health');
  }
}

/** Local configuration and the optional in-process LAN relay. No KEY leaves this class via status. */
export class TransportManager {
  readonly path: string;
  readonly officialOrigin: string;
  private record: TransportConfig;
  private legacyRelay?: string;
  private server?: Relay;
  private readonly hosts: () => string[];

  constructor(folder: string, options: { relayUrl?: string; officialOrigin?: string; lanHosts?: () => string[] } = {}) {
    this.path = join(folder, 'mobile-transport.json');
    this.officialOrigin = normalizeRelay(options.officialOrigin ?? DEFAULT_RELAY);
    this.hosts = options.lanHosts ?? lanAddresses;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      const stat = lstatSync(this.path);
      if (!stat.isFile()) throw new Error('Expected a regular transport config file');
      if ((stat.mode & 0o777) !== 0o600) chmodSync(this.path, 0o600);
      this.record = configSchema.parse(JSON.parse(readFileSync(this.path, 'utf8')));
      if (this.record.mode === 'vps') vpsAddress(this.record.vpsUrl ?? '');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const legacy = options.relayUrl && normalizeRelay(options.relayUrl);
      const kind = legacy ? relayTransport(legacy, this.officialOrigin).kind : 'official';
      this.record = { v: 1, mode: kind, lanPort: 18787 };
      if (legacy && kind === 'vps') this.record.vpsUrl = legacy;
      if (legacy && kind === 'lan') {
        this.record.lanHost = new URL(legacy).hostname;
        this.record.lanPort = Number(new URL(legacy).port) || 18787;
        // Existing relayUrl options keep connecting to the supplied service until the user saves settings.
        this.legacyRelay = legacy;
      }
    }
  }

  get current(): Readonly<TransportConfig> { return this.record; }
  get mode(): TransportMode { return this.record.mode; }
  get key(): string | undefined { return this.record.officialKey; }
  get address(): Address { return this.legacyRelay ? { connectRelay: this.legacyRelay, pairRelay: this.legacyRelay } : this.resolve(this.record); }

  private resolve(config: TransportConfig): Address {
    if (config.mode === 'official') return { connectRelay: this.officialOrigin, pairRelay: this.officialOrigin };
    if (config.mode === 'vps') {
      const relay = vpsAddress(config.vpsUrl ?? '');
      return { connectRelay: relay, pairRelay: relay };
    }
    const host = config.lanHost ?? this.hosts()[0];
    if (!host || !isPrivateIPv4(host)) throw new HostError('BAD_REQUEST', '没有可用的局域网 IPv4，请连接 Wi-Fi 后重新选择');
    return { connectRelay: `ws://127.0.0.1:${config.lanPort}`, pairRelay: `ws://${host}:${config.lanPort}` };
  }

  private checkLan(config = this.record) {
    if (config.mode === 'lan' && !this.hosts().includes(config.lanHost ?? '')) {
      throw new HostError('BAD_REQUEST', '所选局域网地址已不可用，请重新选择本机 IPv4');
    }
  }
  start() {
    if (this.record.mode !== 'lan' || this.legacyRelay || this.server) return;
    this.checkLan();
    this.server = this.listen(this.record.lanPort);
  }
  stop() { void this.server?.stop(true); this.server = undefined; }
  checkPairing() { if (!this.legacyRelay) this.checkLan(); }

  summary(quota?: TransportStatus['quota']) {
    let host = '';
    try { host = new URL(this.address.pairRelay).hostname; } catch { host = this.record.lanHost ?? ''; }
    return { mode: this.record.mode, host, vpsUrl: this.record.vpsUrl, lanHost: this.record.lanHost,
      lanPort: this.record.lanPort, hasOfficialKey: Boolean(this.record.officialKey), lanHosts: this.hosts(),
      ...(this.record.mode === 'official' && quota ? { quota } : {}) };
  }
  snapshot(quota?: TransportStatus['quota']): TransportStatus {
    const status = this.summary(quota);
    return { kind: status.mode, host: status.host, ...(status.quota ? { quota: status.quota } : {}) };
  }

  draft(raw: unknown): TransportDraft {
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) throw new HostError('BAD_REQUEST', '请检查连接方式、KEY 格式与端口（1024–65535）');
    const { confirmed, ...input } = parsed.data;
    const config = configSchema.safeParse({ ...this.record, ...input, v: 1,
      officialKey: input.officialKey?.trim() || this.record.officialKey,
      vpsUrl: input.vpsUrl?.trim() || this.record.vpsUrl,
      lanHost: input.lanHost || this.record.lanHost || (input.mode === 'lan' ? this.hosts()[0] : undefined),
    });
    if (!config.success) throw new HostError('BAD_REQUEST', 'KEY 需为 8–128 位非空白可见字符');
    const value = config.data;
    if (value.vpsUrl) value.vpsUrl = vpsAddress(value.vpsUrl);
    const address = this.resolve(value);
    let previous: string | undefined;
    try { previous = this.address.pairRelay; } catch { /* The user is replacing an unavailable LAN address. */ }
    const changed = JSON.stringify(value) !== JSON.stringify(this.record) || Boolean(this.legacyRelay);
    return { ...address, config: value, changed, confirmed: confirmed === true,
      rebindRequired: value.mode !== this.record.mode || address.pairRelay !== previous };
  }

  async prepare(draft: TransportDraft): Promise<Prepared> {
    if (draft.config.mode === 'vps') await probeRelay(draft.pairRelay);
    let server: Relay | undefined;
    let created = false;
    if (draft.config.mode === 'lan') {
      this.checkLan(draft.config);
      server = this.server?.port === draft.config.lanPort ? this.server : this.listen(draft.config.lanPort);
      created = server !== this.server;
    }
    return { ...draft, server, created };
  }

  discard(prepared: Prepared) { if (prepared.created) void prepared.server?.stop(true); }
  commit(prepared: Prepared): () => void {
    atomicWrite(this.path, `${JSON.stringify(prepared.config)}\n`);
    const old = this.server;
    this.record = prepared.config;
    this.legacyRelay = undefined;
    this.server = prepared.server;
    // Let the old socket drain its rebind/revoke frames before the embedded relay closes.
    return () => { if (old && old !== this.server) void old.stop(false); };
  }
  private listen(port: number): Relay {
    try { return startRelay({ hostname: '0.0.0.0', port }); }
    catch { throw new HostError('CONFLICT', '无法启动局域网中继，请检查该端口是否已被占用'); }
  }
}
