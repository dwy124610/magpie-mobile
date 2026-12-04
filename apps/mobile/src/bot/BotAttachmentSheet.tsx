import { useEffect, useRef, useState } from 'react';
import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import {
  BOT_ATTACHMENT_COUNT_LIMIT, BOT_ATTACHMENT_FILE_LIMIT, BOT_ATTACHMENT_TOTAL_LIMIT,
  botAttachmentFormat, botAttachmentMime, downloadBotAttachment, randomId, uploadBotAttachment,
} from '@magpie-mobile/protocol';
import type { BotAttachment, BotAttachmentCall } from '@magpie-mobile/protocol';
import { nativeRandom } from '../nativeRandom';
import { Button, Label, Sheet } from '../ui';

export type DraftAttachment = { id: string; name: string; size: number; uri: string };
export type SelectedAttachment = { chatId: string; messageId: string; file: BotAttachment };

export function releaseBotDraft(file: Pick<DraftAttachment, 'uri'>) {
  if (!file.uri.startsWith(Paths.cache.uri.replace(/\/?$/, '/'))) return;
  try { new File(file.uri).delete(); } catch { /* The system may already have cleared this cache file. */ }
}

export async function pickBotAttachments(existing: DraftAttachment[]) {
  const selection = await getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (selection.canceled) return;
  const files = [...existing];
  let issue = '';
  for (const asset of selection.assets) {
    const size = asset.size ?? new File(asset.uri).size;
    if (!botAttachmentFormat(asset.name)) issue = '请选择 JPG、PNG、TXT、Markdown、CSV、PDF 或 DOCX。';
    else if (!size || size > BOT_ATTACHMENT_FILE_LIMIT) issue = '单个附件须大于 0 且不超过 10 MiB。';
    else if (files.length >= BOT_ATTACHMENT_COUNT_LIMIT || files.reduce((sum, file) => sum + file.size, 0) + size > BOT_ATTACHMENT_TOTAL_LIMIT) {
      issue = '每条消息最多 3 个附件，合计 20 MiB。';
    } else {
      files.push({ id: randomId(nativeRandom), name: asset.name, size, uri: asset.uri });
      continue;
    }
    releaseBotDraft(asset);
  }
  return { files, issue };
}

export async function uploadBotDraft(call: BotAttachmentCall, files: DraftAttachment[], status: (message: string) => void) {
  for (const [index, file] of files.entries()) {
    const source = new File(file.uri).open(FileMode.ReadOnly);
    try {
      await uploadBotAttachment(call, file.id, {
        name: file.name, size: file.size, read: (offset, length) => {
          source.offset = offset;
          return source.readBytes(length);
        },
      }, offset => status(offset < file.size
        ? '上传附件 ' + (index + 1) + '/' + files.length + ' · ' + Math.floor(offset / file.size * 100) + '%'
        : 'Mac 正在读取附件 ' + (index + 1) + '/' + files.length + '…'));
    } finally { source.close(); }
  }
}

export function BotAttachmentSheet({ item, call, online, onClose }: {
  item: SelectedAttachment; call: BotAttachmentCall; online: boolean; onClose: () => void;
}) {
  const [status, setStatus] = useState('');
  const [issue, setIssue] = useState('');
  const cached = useRef<File | undefined>(undefined);
  const active = useRef(true);
  const lock = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (!lock.current && cached.current) releaseBotDraft(cached.current);
    };
  }, []);

  const run = async (save: boolean) => {
    if (lock.current || (!online && !cached.current)) return;
    lock.current = true;
    setIssue('');
    setStatus('正在从 Mac 读取…');
    try {
      if (!cached.current) {
        const bytes = await downloadBotAttachment(call, item.chatId, item.messageId, item.file, offset => {
          if (active.current) setStatus('正在读取 · ' + Math.floor(offset / item.file.size * 100) + '%');
        });
        if (!active.current) return;
        const folder = new Directory(Paths.cache, 'magpie-bot-files', item.file.id);
        folder.create({ intermediates: true, idempotent: true });
        const output = new File(folder, item.file.name);
        output.create({ overwrite: true });
        try { await output.write(bytes); }
        catch (error) { releaseBotDraft(output); throw error; }
        cached.current = output;
      }
      if (!active.current) return;
      if (!save && await cached.current.canPreview()) await cached.current.preview();
      else if (await isAvailableAsync()) await shareAsync(cached.current.uri, { mimeType: botAttachmentMime[item.file.format], dialogTitle: '打开或保存附件' });
      else throw new Error('系统暂时无法打开此附件。');
    } catch (error) {
      if (active.current) setIssue(error instanceof Error ? error.message : '附件读取失败，请重试。');
    } finally {
      lock.current = false;
      if (active.current) setStatus('');
      else if (cached.current) releaseBotDraft(cached.current);
    }
  };

  return <Sheet title={item.file.name} onClose={onClose}>
    <Label tone="muted">{(item.file.size / 1024).toFixed(1)} KiB</Label>
    {status ? <Label tone="muted">{status}</Label> : null}
    {issue ? <Label tone="danger">{issue}</Label> : null}
    <Button label="预览附件" testID="bot-file-preview" disabled={!!status || (!online && !cached.current)} onPress={() => void run(false)} />
    <Button label="保存或分享原件" testID="bot-file-save" variant="secondary" disabled={!!status || (!online && !cached.current)} onPress={() => void run(true)} />
  </Sheet>;
}
