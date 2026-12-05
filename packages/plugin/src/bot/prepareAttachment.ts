import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BotAttachmentFormat } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';

const textLimit = 32_000;
const unreadable = () => new HostError('BAD_REQUEST', '无法读取附件，请检查文件格式或是否已损坏。');

export async function prepareAttachment(source: string, format: BotAttachmentFormat): Promise<string | Uint8Array> {
  if (format === 'txt' || format === 'md' || format === 'csv') {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(source)).trim(); }
    catch { throw new HostError('BAD_REQUEST', '请将文本文件保存为 UTF-8 后重试。'); }
    if (!text || text.includes('\0')) throw unreadable();
    if (text.length > textLimit) throw new HostError('BAD_REQUEST', '附件文字超过 32,000 字，请拆分后重试。');
    return text;
  }
  const compiled = join(import.meta.dir, '../bot/attachmentWorker.js');
  const worker = existsSync(compiled) ? compiled : join(import.meta.dir, 'attachmentWorker.ts');
  if (!existsSync(worker)) throw new HostError('UNAVAILABLE', '本机的附件运行时未就绪。');
  const cwd = await mkdtemp(join(tmpdir(), 'magpie-attachment-'));
  try {
    const output = join(cwd, 'prepared');
    const child = Bun.spawn([process.execPath, 'run', '--no-install', worker, format, source, output], {
      cwd, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
      env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'en_US.UTF-8', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    });
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
    let code: number;
    try { code = await child.exited; }
    finally { clearTimeout(deadline); }
    if (timedOut) throw new HostError('BAD_REQUEST', '附件解析超时，请拆分文件后重试。');
    if (code === 21) throw new HostError('BAD_REQUEST', '附件没有可提取的文字。请使用含文字的 PDF 或 DOCX。');
    if (code === 22) throw new HostError('BAD_REQUEST', '附件内容过大，请缩小图片或拆分文档后重试。');
    if (code !== 0) throw unreadable();
    return format === 'jpeg' || format === 'png' ? await readFile(output) : await readFile(output, 'utf8');
  } finally { await rm(cwd, { force: true, recursive: true }); }
}
