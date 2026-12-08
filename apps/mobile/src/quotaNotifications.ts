import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { pushChallengeSchema, pushGrantSchema, pushOpenSchema, quotaPushEndpoint, relayAccessHash } from '@magpie-mobile/protocol';
import type { PushTopic } from '@magpie-mobile/protocol';
import type { Companion } from './companion';

const projectId = process.env.EXPO_PUBLIC_MAGPIE_EXPO_PROJECT_ID;
const quotaEndpoint = process.env.EXPO_PUBLIC_MAGPIE_QUOTA_PUSH_URL;
const modelTraceEndpoint = process.env.EXPO_PUBLIC_MAGPIE_MODELTRACE_PUSH_URL || quotaEndpoint;
const options: SecureStore.SecureStoreOptions = { keychainService: 'magpie-mobile', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const storageKey = (macId: string, topic: PushTopic) => `${topic}-push-${macId}`;
export const quotaPushConfigured = Boolean(projectId && quotaEndpoint);
export const modelTracePushConfigured = Boolean(projectId && modelTraceEndpoint);

Notifications.setNotificationHandler({
  handleNotification: async notification => {
    const challenge = pushChallengeSchema.safeParse(notification.request.content.data).success;
    return { shouldShowBanner: !challenge, shouldShowList: !challenge, shouldPlaySound: false, shouldSetBadge: false };
  },
});

function send(topic: PushTopic, operation: string, payload: object, capability?: string) {
  const endpoint = topic === 'modeltrace' ? modelTraceEndpoint : quotaEndpoint;
  if (!endpoint) throw new Error('当前构建未配置后台推送');
  return fetch(quotaPushEndpoint(endpoint, operation), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(9_000),
    headers: { 'Content-Type': 'application/json', ...(capability ? { Authorization: `Bearer ${capability}` } : {}) },
    body: JSON.stringify(payload),
  });
}

export function listenQuotaNotifications(open: (macId: string) => void, openFingerprint?: (macId: string, runId: string) => void) {
  let lastAlert: string | undefined;
  const receive = (response: Notifications.NotificationResponse | null) => {
    if (response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const parsed = pushOpenSchema.safeParse(response.notification.request.content.data);
    if (!parsed.success || lastAlert === parsed.data.alertId) return;
    lastAlert = parsed.data.alertId;
    if (parsed.data.type === 'magpie-modeltrace-alert') openFingerprint?.(parsed.data.macId, parsed.data.alertId);
    else open(parsed.data.macId);
    void Notifications.clearLastNotificationResponseAsync().catch(() => {});
  };
  const listener = Notifications.addNotificationResponseReceivedListener(receive);
  receive(Notifications.getLastNotificationResponse());
  return () => listener.remove();
}

export async function revokeQuotaNotifications(macId: string, topic: PushTopic = 'quota') {
  const raw = await SecureStore.getItemAsync(storageKey(macId, topic), options);
  if (!raw) return;
  const grant = pushGrantSchema.parse(JSON.parse(raw));
  if (grant.expiresAt > Date.now()) {
    const reply = await send(topic, 'revoke', {}, grant.capability);
    if (!reply.ok && reply.status !== 403) throw new Error('后台通知暂停失败，请重试');
  }
  await SecureStore.deleteItemAsync(storageKey(macId, topic), options);
}

export async function setQuotaNotifications(companion: Companion, enabled: boolean, topic: PushTopic = 'quota') {
  const macId = companion.store.getState().activeMacId;
  if (!macId) throw new Error('请先连接已绑定的电脑');
  const method = topic === 'quota' ? 'subscriptions.push' : 'modelTrace.push';
  const ticketMethod = topic === 'quota' ? 'subscriptions.pushTicket' : 'modelTrace.pushTicket';
  if (!enabled) {
    await companion.run(method, {});
    await revokeQuotaNotifications(macId, topic);
    return;
  }
  if (!(topic === 'modeltrace' ? modelTracePushConfigured : quotaPushConfigured)) throw new Error('当前构建未配置后台推送');
  if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync(topic === 'quota' ? 'subscription-quota' : 'model-fingerprints', {
    name: topic === 'quota' ? '管家订阅额度提醒' : '管家模型指纹巡检', importance: Notifications.AndroidImportance.DEFAULT,
  });
  const permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) throw new Error('请在系统设置中允许 Magpie 通知');
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  if (companion.store.getState().activeMacId !== macId) throw new Error('电脑已切换，请重试');
  const { quotaPushTicket } = await companion.run(ticketMethod, { tokenHash: relayAccessHash(token) });
  if (!quotaPushTicket) throw new Error('请在电脑上为这台手机允许后台通知');
  const seen = new Map<string, string>();
  let claimId: string | undefined;
  let delivered: ((nonce: string) => void) | undefined;
  const subscription = Notifications.addNotificationReceivedListener(notification => {
    const result = pushChallengeSchema.safeParse(notification.request.content.data);
    if (!result.success) return;
    const { id, nonce } = result.data;
    if (claimId === id) delivered?.(nonce);
    else if (seen.size < 8) seen.set(id, nonce);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const claim = await send(topic, 'challenge', { macId, ...quotaPushTicket, token, ...(topic === 'modeltrace' ? { topic } : {}) });
    if (!claim.ok) throw new Error('推送服务暂时无法验证这台手机');
    const { id } = await claim.json() as { id: string };
    claimId = id;
    const nonce = seen.get(id) ?? await new Promise<string>((resolve, reject) => {
      delivered = resolve;
      timer = setTimeout(() => reject(new Error('手机未收到推送验证，请检查系统通知权限后重试')), 22_000);
    });
    const response = await send(topic, 'confirm', { id, nonce });
    if (!response.ok) throw new Error('推送验证失败，请重试');
    const grant = pushGrantSchema.parse(await response.json());
    try {
      if (companion.store.getState().activeMacId !== macId) throw new Error('电脑已切换，请重试');
      await SecureStore.setItemAsync(storageKey(macId, topic), JSON.stringify(grant), options);
      await companion.run(method, { capability: grant.capability });
    } catch (error) {
      await send(topic, 'revoke', {}, grant.capability).catch(() => {});
      throw error;
    }
  } finally {
    clearTimeout(timer);
    subscription.remove();
  }
}
