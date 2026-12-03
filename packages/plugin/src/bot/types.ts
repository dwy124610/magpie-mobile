import { z } from 'zod';
import { botModelIdSchema, id, parseAction, transportId } from '@magpie-mobile/protocol';
import type { Action, BotModel, MagpieStateSnapshot } from '@magpie-mobile/protocol';

export const botWriteMethods = [
  'account.update', 'seat.unrest', 'quota.setAutoReset', 'quota.spendReset', 'account.checkin',
  'provider.setPoolAndPolicy', 'agent.setModel', 'agent.setEffort', 'agent.setServiceTier',
  'profile.apply', 'profile.delete', 'group.create', 'group.update', 'group.delete',
] as const;
export type BotWrite = Extract<Action, { method: typeof botWriteMethods[number] }>;
export const botWriteSchema = z.custom<BotWrite>(value => {
  if (!value || typeof value !== 'object' || !('method' in value) || typeof value.method !== 'string' || !('params' in value)) return false;
  return botWriteMethods.some(method => method === value.method) && !!parseAction(value.method, value.params);
});
export const speedScopeSchema = z.strictObject({ providerId: id.optional(), accountPin: id.optional(), model: botModelIdSchema.optional() });
export type SpeedScope = z.infer<typeof speedScopeSchema>;
export const storedActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('write'), action: botWriteSchema }),
  z.strictObject({ kind: z.literal('speed'), scope: speedScopeSchema }),
]);
export const boundActionSchema = z.strictObject({ id: transportId, command: storedActionSchema });
export type BoundAction = z.infer<typeof boundActionSchema>;
export type StoredAction = z.infer<typeof storedActionSchema>;

export type Quota = MagpieStateSnapshot['quotas'][number];
export type Snapshot = MagpieStateSnapshot;
export type ModelCatalog = readonly BotModel[];
export type BotCapabilities = {
  pools: boolean;
  autoReset: boolean;
  checkin: boolean;
  groups: boolean;
  profiles: boolean;
  slots: boolean;
  reset: 'none' | 'generic' | 'window';
};
