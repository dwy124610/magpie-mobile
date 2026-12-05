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

export function quotaModelFamily(model: string): string | undefined {
  const names = model.toLowerCase().split('/');
  if (names.some(name => /^(?:gpt(?:[.-]|\d|$)|o[1-9](?:[-.]|$)|openai(?:[-_]|$)|codex(?:[-_]|$))/.test(name))) return 'GPT';
  if (names.some(name => /^(?:claude(?:[-_.]|$)|anthropic(?:[-_]|$))/.test(name))) return 'Claude';
  if (names.some(name => /^gemini(?:[-_.]|$)/.test(name))) return 'Gemini';
  if (names.some(name => /^deepseek(?:[-_.]|$)/.test(name))) return 'DeepSeek';
  return undefined;
}

export function quotaWindowMinutes(name: string): number | undefined {
  const normalized = name.trim().toLowerCase();
  if (['day', 'daily', 'today', '每日', '当日', '今日', '日额度'].includes(normalized)) return 24 * 60;
  if (['week', 'weekly', '本周', '每周', '周额度', '全模型周限额'].includes(normalized)) return 7 * 24 * 60;
  const match = normalized.match(/^(\d{1,3})[\s-]*(m|min(?:utes?)?|分钟|h|hr|hours?|小时|d|days?|天)(?:窗口|额度)?$/u);
  if (!match) return undefined;
  const unit = match[2]!;
  const scale = /^(d|天)/u.test(unit) ? 1440 : /^(h|小时)/u.test(unit) ? 60 : 1;
  const minutes = Number(match[1]) * scale;
  return minutes > 0 && minutes <= 31 * 1440 ? minutes : undefined;
}
