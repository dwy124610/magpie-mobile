import { DEFAULT_RELAY, parsePairUri, relayTransport } from '@magpie-mobile/protocol';
import type { TransportStatus } from '@magpie-mobile/protocol';

export type ConnectionIssue = 'quota_exceeded' | 'key_required' | 'key_invalid' | 'key_revoked' | 'rebind_required';

export const connectionIssueText: Record<ConnectionIssue, string> = {
  quota_exceeded: '流量已用尽。请在 Mac 更新 KEY 后重连；如改用局域网 / 自建服务器，请重新扫码。',
  key_required: 'Mac 暂未连接加密中继。请在 Mac 填写官方 KEY 后重新连接。',
  key_invalid: 'Mac 暂未连接加密中继。请在 Mac 更新有效 KEY 后重新连接。',
  key_revoked: 'Mac 暂未连接加密中继。请在 Mac 更新有效 KEY 后重新连接。',
  rebind_required: 'Mac 已更换连接方式，请到侧边栏刷新二维码后重新绑定。',
};

export function connectionIssueForClose(code: number): ConnectionIssue | null {
  const issues: Partial<Record<number, ConnectionIssue>> = {
    4008: 'quota_exceeded', 4009: 'key_required', 4010: 'key_invalid', 4011: 'key_revoked',
  };
  return issues[code] ?? null;
}

export function relayUnavailable(relay: string | undefined, officialOrigin = DEFAULT_RELAY): string {
  if (relay) {
    const { kind } = relayTransport(relay, officialOrigin);
    if (kind === 'lan') return '无法连上局域网中继。请与 Mac 连同一 Wi-Fi，关闭蜂窝，并允许本地网络权限；仍无法连接时检查 Mac 防火墙。';
    if (kind === 'vps') return '无法连接自建中继，请确认服务器在线后重试。';
    return '无法连接官方中继，请确认网络正常后重试。';
  }
  return '无法连接这台 Mac。请检查 Mac；如已更换连接方式，请重新扫码。';
}

export function pairRelayPreview(link: string, officialOrigin = DEFAULT_RELAY): string | null {
  try {
    const { kind } = relayTransport(parsePairUri(link.trim()).relay, officialOrigin);
    return kind === 'official' ? '将通过官方中继连接' : kind === 'lan' ? '将通过局域网连接' : '将通过自建中继连接';
  } catch { return null; }
}

/** Snapshot quota is only current while this Mac is online. Other rows use their saved address. */
export function macRelayLabel(relay: string, current?: {
  online: boolean; transport?: TransportStatus; issue?: ConnectionIssue | null;
}, officialOrigin = DEFAULT_RELAY): string {
  const transport = current?.online && current.transport ? current.transport : relayTransport(relay, officialOrigin);
  if (transport.kind === 'lan') return `局域网 · ${transport.host}`;
  if (transport.kind === 'vps') return `自建 · ${transport.host}`;
  if (current?.issue === 'quota_exceeded') return '官方 · 流量已用尽';
  if (current?.online && transport.quota) {
    const { usedBytes, quotaBytes } = transport.quota;
    return `官方 · 余 ${(Math.max(0, quotaBytes - usedBytes) / 1024 ** 3).toFixed(1)} GiB`;
  }
  return current?.online ? '官方 · 已连接' : '官方';
}
