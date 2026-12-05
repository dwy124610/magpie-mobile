import { z } from 'zod';
import { BOT_TEXT_LIMIT, BOT_THINKING_LIMIT, botMessageSchema, botPresetSchema } from './bot';
import { count, timestamp, transportId } from './state';

export const ORIGINAL_BOT_CHAT = 'magpie_original_chat';
export const BOT_CHAT_PAGE_SIZE = 20;

const title = z.string().trim().min(1).max(80);
export const botChatSummarySchema = z.strictObject({ id: transportId, title, updatedAt: timestamp });
export const botChatStepSchema = z.strictObject({
  label: z.string().min(1).max(120), state: z.enum(['planned', 'running', 'waiting', 'done', 'failed', 'stopped']),
  detail: z.string().max(300).optional(),
});
export const botChatRunSchema = z.strictObject({
  state: z.enum(['running', 'waiting', 'done', 'failed', 'stopped']),
  steps: z.array(botChatStepSchema).max(24),
  canRegenerate: z.boolean(),
  thinking: z.string().max(BOT_THINKING_LIMIT).optional(),
  thinkingMs: count.max(600_000).optional(),
});
export const botChatItemSchema = z.strictObject({
  message: botMessageSchema,
  run: botChatRunSchema.optional(),
  versions: z.array(transportId).min(1).optional(),
});

const chat = { chatId: transportId };
export const botChatRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list') }),
  z.strictObject({ kind: z.literal('open'), ...chat, before: count.optional() }),
  z.strictObject({ kind: z.literal('send'), chatId: transportId.optional(), text: z.string().trim().min(1).max(1600),
    preset: botPresetSchema.optional(), sourceId: transportId.optional(), interrupt: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('stop'), ...chat, messageId: transportId }),
  z.strictObject({ kind: z.literal('regenerate'), ...chat, messageId: transportId }),
  z.strictObject({ kind: z.literal('version'), ...chat, messageId: transportId, versionId: transportId }),
  z.strictObject({ kind: z.literal('rename'), ...chat, title }),
  z.strictObject({ kind: z.literal('delete'), ...chat }),
]);
export const botChatResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), chats: z.array(botChatSummarySchema) }),
  z.strictObject({ kind: z.literal('open'), ...chat, revision: count, items: z.array(botChatItemSchema).max(BOT_CHAT_PAGE_SIZE), before: count.optional() }),
  z.strictObject({ kind: z.literal('sent'), ...chat, messageId: transportId }),
  z.strictObject({ kind: z.literal('ok'), ...chat }),
]);
export const botChatEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('changed'), ...chat, revision: count }),
  z.strictObject({ kind: z.literal('thinking'), ...chat, messageId: transportId, thinking: z.string().max(BOT_THINKING_LIMIT), thinkingMs: count }),
  z.strictObject({ kind: z.literal('text'), ...chat, messageId: transportId, text: z.string().max(BOT_TEXT_LIMIT), thinkingMs: count.optional() }),
]);

export type BotChatRequest = z.infer<typeof botChatRequestSchema>;
export type BotChatResult = z.infer<typeof botChatResultSchema>;
export type BotChatEvent = z.infer<typeof botChatEventSchema>;
export type BotChatSummary = z.infer<typeof botChatSummarySchema>;
export type BotChatRun = z.infer<typeof botChatRunSchema>;
export type BotChatItem = z.infer<typeof botChatItemSchema>;
