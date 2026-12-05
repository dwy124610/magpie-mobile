import { z } from 'zod';

const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const base = { version: z.literal(1), id: uuid };
export const arenaRequestSchema = z.union([
  z.strictObject({ ...base, path: z.string().min(2).max(180).startsWith('/'), seat: uuid.optional(),
    body: z.record(z.string(), z.unknown()).refine(body => JSON.stringify(body).length <= 8192).optional() }),
  z.strictObject({ ...base, part: z.number().int().min(1).max(31) }),
]);
export const arenaReplySchema = z.strictObject({
  status: z.number().int().min(200).max(599),
  data: z.string().max(350_000),
  parts: z.number().int().min(2).max(32).optional(),
});
export type ArenaRequest = z.infer<typeof arenaRequestSchema>;
export type ArenaReply = z.infer<typeof arenaReplySchema>;
