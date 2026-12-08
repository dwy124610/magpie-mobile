import { z } from 'zod';

const instant = z.number().int().min(0).max(8.64e15);
const percent = z.number().min(0).max(100);
const point = z.strictObject({ at: instant, left: percent, resetsAt: instant.optional(), start: instant.optional() });
export const subscriptionWindowSchema = z.strictObject({
  kind: z.enum(['5h', 'week']), left: percent.optional(), readAt: instant.optional(), resetsAt: instant.optional(),
  history: z.array(point).max(180),
});
const account = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{12}$/), windows: z.array(subscriptionWindowSchema).max(2) });
const group = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{12}$/), provider: z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/), comparable: z.boolean(), accounts: z.array(account).max(80) });
export const subscriptionsSchema = z.strictObject({ groups: z.array(group).max(80), historyAvailable: z.boolean() });
export const subscriptionAccessSchema = z.strictObject({ shared: z.boolean(), notificationsAllowed: z.boolean(), notificationsEnabled: z.boolean() });
export type Subscriptions = z.infer<typeof subscriptionsSchema>;
export type SubscriptionAccess = z.infer<typeof subscriptionAccessSchema>;
