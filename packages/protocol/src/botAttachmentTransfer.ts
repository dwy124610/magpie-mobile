import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad, hex } from '@scure/base';
import { BOT_ATTACHMENT_CHUNK } from './botAttachment';
import type { BotAttachment, BotAttachmentRequest, BotAttachmentResult } from './botAttachment';

export type BotAttachmentCall = (request: BotAttachmentRequest) => Promise<BotAttachmentResult>;
type Source = { name: string; size: number; read(offset: number, length: number): Promise<Uint8Array> };

export async function uploadBotAttachment(call: BotAttachmentCall, id: string, source: Source, progress: (sent: number) => void) {
  const opened = await call({ kind: 'begin', id, name: source.name, size: source.size });
  if (opened.kind !== 'upload' || opened.id !== id || opened.offset > source.size) throw new Error('附件上传状态无效。');
  let offset = opened.offset;
  progress(offset);
  while (offset < source.size) {
    const length = Math.min(BOT_ATTACHMENT_CHUNK, source.size - offset);
    const bytes = await source.read(offset, length);
    if (bytes.length !== length) throw new Error('文件读取中断，请重新选择。');
    const result = await call({ kind: 'chunk', id, offset, data: base64urlnopad.encode(bytes) });
    if (result.kind !== 'upload' || result.id !== id || result.offset !== offset + length) throw new Error('附件上传进度已变化，请重试。');
    offset = result.offset;
    progress(offset);
  }
  const done = await call({ kind: 'finish', id });
  if (done.kind !== 'ready' || done.file.id !== id || done.file.size !== source.size) throw new Error('附件暂未处理完成。');
  return done.file;
}

export async function downloadBotAttachment(call: BotAttachmentCall, chatId: string, messageId: string, file: BotAttachment,
  progress: (read: number) => void) {
  const bytes = new Uint8Array(file.size);
  for (let offset = 0; offset < bytes.length;) {
    const chunk = await call({ kind: 'read', chatId, messageId, id: file.id, offset });
    if (chunk.kind !== 'chunk' || chunk.id !== file.id || chunk.offset !== offset) throw new Error('附件读取进度已变化，请重试。');
    const data = base64urlnopad.decode(chunk.data);
    if (data.length !== Math.min(BOT_ATTACHMENT_CHUNK, bytes.length - offset)) throw new Error('附件下载不完整，请重试。');
    bytes.set(data, offset);
    offset += data.length;
    progress(offset);
  }
  if (hex.encode(sha256(bytes)) !== file.sha256) throw new Error('附件校验失败，请重新下载。');
  return bytes;
}
