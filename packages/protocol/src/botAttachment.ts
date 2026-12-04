import { z } from 'zod';
import { count, transportId } from './state';

export const BOT_ATTACHMENT_COUNT_LIMIT = 3;
export const BOT_ATTACHMENT_FILE_LIMIT = 10 * 1024 * 1024;
export const BOT_ATTACHMENT_TOTAL_LIMIT = 20 * 1024 * 1024;
export const BOT_ATTACHMENT_CHUNK = 256 * 1024;

const formats = ['jpeg', 'png', 'txt', 'md', 'csv', 'pdf', 'docx'] as const;
const formatSchema = z.enum(formats);
export type BotAttachmentFormat = z.infer<typeof formatSchema>;
export function botAttachmentFormat(name: string): BotAttachmentFormat | undefined {
  if (!name || name.length > 160 || /[\\/\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u.test(name)) return;
  const ext = name.split('.').at(-1)?.toLowerCase();
  if (!ext || ext === name.toLowerCase()) return;
  const format = ext === 'jpg' ? 'jpeg' : ext === 'markdown' ? 'md' : ext;
  return formats.find(item => item === format);
}

export const botAttachmentMime: Record<BotAttachmentFormat, string> = {
  jpeg: 'image/jpeg', png: 'image/png', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const name = z.string().min(1).max(160).refine(value => botAttachmentFormat(value) !== undefined);
const size = count.min(1).max(BOT_ATTACHMENT_FILE_LIMIT);
const offset = count.max(BOT_ATTACHMENT_FILE_LIMIT);
const data = z.string().min(2).max(Math.ceil(BOT_ATTACHMENT_CHUNK * 4 / 3)).regex(/^[\w-]+$/);
const id = { id: transportId };
export const botAttachmentSchema = z.strictObject({
  ...id, name, size, format: formatSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).refine(file => botAttachmentFormat(file.name) === file.format);
export const botAttachmentRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('begin'), ...id, name, size }),
  z.strictObject({ kind: z.literal('chunk'), ...id, offset, data }),
  z.strictObject({ kind: z.literal('finish'), ...id }),
  z.strictObject({ kind: z.literal('abort'), ...id }),
  z.strictObject({ kind: z.literal('read'), ...id, chatId: transportId, messageId: transportId, offset }),
]);
export const botAttachmentResultSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('upload'), ...id, offset }),
  z.strictObject({ kind: z.literal('ready'), file: botAttachmentSchema }),
  z.strictObject({ kind: z.literal('chunk'), ...id, offset, data }),
  z.strictObject({ kind: z.literal('ok'), ...id }),
]);

export type BotAttachment = z.infer<typeof botAttachmentSchema>;
export type BotAttachmentRequest = z.infer<typeof botAttachmentRequestSchema>;
export type BotAttachmentResult = z.infer<typeof botAttachmentResultSchema>;
