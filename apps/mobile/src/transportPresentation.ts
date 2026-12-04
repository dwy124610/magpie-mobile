import { DEFAULT_RELAY, relayKeyFailure, relayTransport } from '@magpie-mobile/protocol';
import type { TransportKind } from '@magpie-mobile/protocol';

// Set only when building the app for a dedicated test relay.
const testOfficial = process.env.EXPO_PUBLIC_MAGPIE_TEST_OFFICIAL_RELAY;
export const describeRelay = (relay: string) => relayTransport(relay, relay === DEFAULT_RELAY ? DEFAULT_RELAY : testOfficial);
export const transportNames = { official: '官方', lan: '局域网', vps: '自建' } as const;
export type TransportFailure = NonNullable<ReturnType<typeof relayKeyFailure>> | 'rebind';
export const transportFailures: Record<TransportFailure, string> = {
  quota_exceeded: '请在 Mac 更新 KEY 后重连。如已改用局域网或自建服务器，请重新扫码。',
  key_required: '请在 Mac 上填写官方中继 KEY，然后重新连接。',
  key_invalid: '请在 Mac 上更新官方中继 KEY，然后重新连接。',
  key_revoked: '请在 Mac 上更新官方中继 KEY，然后重新连接。',
  rebind: 'Mac 已更换连接方式，请到侧边栏刷新二维码后重新绑定。',
};
const offline = '无法连接这台 Mac。请检查 Mac，如已更换连接方式，请重新扫码。';
export function relayOffline(kind?: TransportKind) {
  if (kind === 'lan') return '无法连上局域网中继。请与 Mac 连同一 Wi-Fi，关闭蜂窝，并检查本地网络权限和 Mac 防火墙。';
  if (kind === 'vps') return '无法连接自建中继，请确认服务器在线后重试。如已更换连接方式，请重新扫码。';
  if (kind === 'official') return '无法连接官方中继，请检查网络后重试。如已更换连接方式，请重新扫码。';
  return offline;
}
