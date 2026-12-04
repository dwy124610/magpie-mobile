import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  BOT_ATTACHMENT_CHUNK, BOT_ATTACHMENT_COUNT_LIMIT, BOT_ATTACHMENT_FILE_LIMIT, BOT_ATTACHMENT_TOTAL_LIMIT,
  botAttachmentFormat, botAttachmentSchema, count, transportId,
} from '@magpie-mobile/protocol';
import type { BotAttachment, BotAttachmentRequest, BotAttachmentResult } from '@magpie-mobile/protocol';
import { atomicWrite, Serial } from '../atomic';
import { HostError } from '../hostContract';
import { prepareAttachment } from './prepareAttachment';
import { replySafeText } from './tools';

const stageLifetime = 60 * 60 * 1000;
const refSchema = z.strictObject({ chatId: transportId, messageId: transportId });
type MessageRef = z.infer<typeof refSchema>;
const entrySchema = z.strictObject({
  id: transportId, owner: z.string().min(1).max(160), name: z.string().max(160),
  size: count.min(1).max(BOT_ATTACHMENT_FILE_LIMIT), started: count,
  file: botAttachmentSchema.optional(), ref: refSchema.optional(),
});
type Entry = z.infer<typeof entrySchema>;
const manifestSchema = z.array(entrySchema);
const missing = () => new HostError('NOT_FOUND', '找不到该附件，请刷新对话或重新选择文件。');
const changed = () => new HostError('CONFLICT', '附件传输状态已变化，请重试。');

export type AttachmentContent = { type: 'text'; text: string } |
  { type: 'image_url'; image_url: { url: string } };

export class BotAttachments {
  private readonly root: string;
  private readonly path: string;
  private readonly queue = new Serial();
  private entries?: Map<string, Entry>;

  constructor(statePath: string, private readonly live: (ref: MessageRef) => boolean, private readonly now: () => number) {
    this.root = join(dirname(statePath), 'mobile-bot-attachments');
    this.path = join(this.root, 'index.json');
  }

  private original(id: string) { return join(this.root, id + '.original'); }
  private prepared(id: string) { return join(this.root, id + '.input'); }

  private index(): Map<string, Entry> {
    if (!this.entries) {
      if (!existsSync(this.root)) return new Map();
      if (!lstatSync(this.root).isDirectory()) throw new Error('Expected an attachment directory');
      const entries = existsSync(this.path) ? manifestSchema.parse(JSON.parse(readFileSync(this.path, 'utf8'))) : [];
      this.entries = new Map(entries.map(entry => [entry.id, entry]));
    }
    return this.entries;
  }

  private save(index: Map<string, Entry>) {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (!lstatSync(this.root).isDirectory()) throw new Error('Expected an attachment directory');
    atomicWrite(this.path, JSON.stringify([...index.values()]));
    this.entries = index;
  }

  private put(entry: Entry) {
    const next = new Map(this.index());
    next.set(entry.id, entry);
    this.save(next);
  }

  private remove(entry: Entry) {
    for (const path of [this.original(entry.id), this.prepared(entry.id)]) {
      try { unlinkSync(path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    const next = new Map(this.index());
    next.delete(entry.id);
    this.save(next);
  }

  files(ref: MessageRef): BotAttachment[] {
    return [...this.index().values()].flatMap(entry =>
      entry.file && entry.ref?.chatId === ref.chatId && entry.ref.messageId === ref.messageId ? [entry.file] : []);
  }

  byMessage(): Map<string, BotAttachment[]> {
    const byMessage = new Map<string, BotAttachment[]>();
    for (const { file, ref } of this.index().values()) {
      if (!file || !ref) continue;
      const list = byMessage.get(ref.messageId) ?? [];
      list.push(file);
      byMessage.set(ref.messageId, list);
    }
    return byMessage;
  }

  staged(ids: string[], owner: string): BotAttachment[] {
    const index = this.index();
    const files = ids.map(id => {
      const entry = index.get(id);
      if (!entry?.file || entry.owner !== owner || entry.ref || entry.started + stageLifetime <= this.now()) throw missing();
      return entry.file;
    });
    if (files.length > BOT_ATTACHMENT_COUNT_LIMIT || files.reduce((sum, file) => sum + file.size, 0) > BOT_ATTACHMENT_TOTAL_LIMIT) {
      throw new HostError('BAD_REQUEST', '一条消息的附件合计最多 20 MiB。');
    }
    return files;
  }

  bind(files: BotAttachment[], owner: string, ref: MessageRef): () => void {
    this.staged(files.map(file => file.id), owner);
    const next = new Map(this.index());
    for (const file of files) next.set(file.id, { ...next.get(file.id)!, ref });
    this.save(next);
    return () => {
      const original = new Map(this.index());
      for (const file of files) original.set(file.id, { ...original.get(file.id)!, ref: undefined });
      this.save(original);
    };
  }

  input(files: BotAttachment[]): AttachmentContent[] {
    let remaining = 32_000;
    return files.map(file => {
      const path = this.prepared(file.id);
      if (file.format === 'jpeg' || file.format === 'png') {
        return { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + readFileSync(path).toString('base64') } };
      }
      const body = replySafeText(readFileSync(path, 'utf8'), 32_001);
      remaining -= body.length;
      if (remaining < 0) throw new HostError('BAD_REQUEST', '附件文字合计超过 32,000 字，请减少附件后重试。');
      return { type: 'text', text: JSON.stringify({ file: replySafeText(file.name, 160), content: body }) };
    });
  }

  collect(chatId?: string): Promise<void> {
    return this.queue.run(() => {
      for (const entry of this.index().values()) {
        if (entry.ref ? (chatId === undefined || entry.ref.chatId === chatId) && !this.live(entry.ref)
          : entry.started + stageLifetime <= this.now()) this.remove(entry);
      }
    });
  }

  request(params: BotAttachmentRequest, owner: string): Promise<BotAttachmentResult> {
    return this.queue.run(async () => {
      const index = this.index();
      const entry = index.get(params.id);
      if (params.kind === 'read') {
        if (!entry?.ref || !entry.file || entry.ref.chatId !== params.chatId || entry.ref.messageId !== params.messageId ||
            !this.live(entry.ref)) throw missing();
        if (params.offset >= entry.size) throw changed();
        const fd = openSync(this.original(entry.id), 'r');
        try {
          const buffer = Buffer.alloc(Math.min(BOT_ATTACHMENT_CHUNK, entry.size - params.offset));
          if (fstatSync(fd).size !== entry.size || readSync(fd, buffer, 0, buffer.length, params.offset) !== buffer.length) throw missing();
          return { kind: 'chunk', id: entry.id, offset: params.offset, data: buffer.toString('base64url') };
        } finally { closeSync(fd); }
      }
      if (params.kind === 'begin') {
        if (entry && entry.owner !== owner) throw missing();
        if (entry && !entry.ref && entry.started + stageLifetime <= this.now()) this.remove(entry);
        else if (entry) {
          if (entry.name !== params.name || entry.size !== params.size) throw changed();
          const path = this.original(entry.id);
          if (!entry.file && !entry.ref && !existsSync(path)) writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
          return { kind: 'upload', id: entry.id, offset: lstatSync(path).size };
        }
        const staged = [...this.index().values()].filter(item => !item.ref);
        if (staged.reduce((sum, item) => sum + item.size, 0) + params.size > 128 * 1024 * 1024 ||
            staged.filter(item => item.owner === owner).reduce((sum, item) => sum + item.size, 0) + params.size > 2 * BOT_ATTACHMENT_TOTAL_LIMIT) {
          throw new HostError('CONFLICT', '有附件正在传输，请移除未发送的附件后重试。');
        }
        mkdirSync(this.root, { recursive: true, mode: 0o700 });
        if (!lstatSync(this.root).isDirectory()) throw new Error('Expected an attachment directory');
        const original = this.original(params.id);
        // Reserve the id before creating the file so an interrupted upload is still collectable.
        this.put({ id: params.id, owner, name: params.name, size: params.size, started: this.now() });
        try { writeFileSync(original, '', { flag: 'wx', mode: 0o600 }); }
        catch (error) { this.remove(this.index().get(params.id)!); throw error; }
        return { kind: 'upload', id: params.id, offset: 0 };
      }
      if (!entry || entry.owner !== owner) throw missing();
      if (params.kind === 'abort') {
        if (!entry.ref) this.remove(entry);
        return { kind: 'ok', id: params.id };
      }
      const original = this.original(entry.id);
      if (params.kind === 'chunk') {
        if (entry.ref) throw changed();
        const bytes = Buffer.from(params.data, 'base64url');
        if (!bytes.length || bytes.length > BOT_ATTACHMENT_CHUNK || bytes.toString('base64url') !== params.data ||
            params.offset + bytes.length > entry.size) throw new HostError('BAD_REQUEST', '附件分块无效。');
        const fd = openSync(original, 'r+');
        try {
          const current = fstatSync(fd).size;
          if (params.offset === current && !entry.file) {
            if (writeSync(fd, bytes, 0, bytes.length, current) !== bytes.length) throw changed();
            return { kind: 'upload', id: entry.id, offset: current + bytes.length };
          }
          if (params.offset + bytes.length <= current) {
            const previous = Buffer.alloc(bytes.length);
            if (readSync(fd, previous, 0, bytes.length, params.offset) === bytes.length && previous.equals(bytes)) {
              return { kind: 'upload', id: entry.id, offset: current };
            }
          }
          throw changed();
        } finally { closeSync(fd); }
      }
      if (entry.file) return { kind: 'ready', file: entry.file };
      if (lstatSync(original).size !== entry.size) throw changed();
      const format = botAttachmentFormat(entry.name);
      if (!format) throw new HostError('BAD_REQUEST', '暂不支持该附件格式。');
      const prepared = await prepareAttachment(original, format);
      const raw = openSync(original, 'r+');
      try { fsyncSync(raw); } finally { closeSync(raw); }
      writeFileSync(this.prepared(entry.id), prepared, { mode: 0o600, flush: true });
      const sha256 = new Bun.CryptoHasher('sha256').update(readFileSync(original)).digest('hex');
      const file = { id: entry.id, name: entry.name, size: entry.size, format, sha256 };
      this.put({ ...entry, file });
      return { kind: 'ready', file };
    });
  }
}
