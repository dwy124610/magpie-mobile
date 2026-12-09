import { z } from 'zod';
import { count, id, timestamp } from './state';

export const quotaUsageSchema = z.object({
  scope: z.enum(['window', 'recent']),
  startsAt: timestamp,
  endsAt: timestamp,
  bucketMinutes: count.min(1),
  partial: z.boolean(),
  calls: count,
  buckets: z.array(z.object({ startsAt: timestamp, endsAt: timestamp, calls: count })).max(60),
  projects: z.array(z.object({ name: id, calls: count })).max(6),
  recent: z.array(z.object({ occurredAt: timestamp, project: id.optional(), agent: id, model: id })).max(12),
});
export type QuotaUsage = z.infer<typeof quotaUsageSchema>;
