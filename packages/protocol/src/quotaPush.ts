import { z } from 'zod';
import { relayAccessHash } from './crypto';
import { transportId } from './state';

export const quotaPushPath = '/v1/quota-push/';
export const pushTopicSchema = z.enum(['quota', 'modeltrace']);
export type PushTopic = z.infer<typeof pushTopicSchema>;
export const pushSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const pushTicketSchema = z.strictObject({
  publicKey: pushSecretSchema, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/), expiresAt: z.number().int().positive(),
});
export const pushTicketNonce = (mobileId: string, tokenHash: string, expiresAt: number, topic: PushTopic = 'quota') =>
  relayAccessHash(JSON.stringify([topic === 'quota' ? 'magpie-quota-push-v1' : 'magpie-modeltrace-push-v1', mobileId, tokenHash, expiresAt]));
export const pushBindingSchema = z.strictObject({ macId: transportId, mobileId: transportId });
export const pushChallengeSchema = z.strictObject({ type: z.literal('magpie-quota-challenge'), id: transportId, nonce: pushSecretSchema });
export const pushOpenSchema = z.strictObject({ type: z.enum(['magpie-quota-alert', 'magpie-modeltrace-alert']), macId: transportId, alertId: transportId });
export const pushGrantSchema = z.strictObject({ capability: pushSecretSchema, expiresAt: z.number().int().positive() });
export function quotaPushEndpoint(base: string, operation: string) {
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== quotaPushPath) {
    throw new Error('推送服务需要有效的 HTTPS 地址');
  }
  return new URL(operation, url).href;
}
