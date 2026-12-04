import { botTargetSchema, randomId } from '@magpie-mobile/protocol';
import { BotUpstreamError } from '../bot/agent';
import type { Complete } from '../bot/agent';
import { HostError } from '../hostContract';
import { loopbackGateway, readAccounts } from './access';
import type { HostOptions } from './access';
import { checkProviderConfig, checkScope, requireProvider, resolveLiveAccount } from './executeGateway';
import { row, str } from './collectSafe';

export const botHeaders = () => ({
  'User-Agent': 'Magpie-Mobile-Bot',
  'X-Magpie-Session': `magpie-mobile-bot-${randomId()}`,
});

export function replyId(value: unknown): string | undefined {
  const id = str(row(value).id);
  return /^[A-Za-z0-9_.:-]{1,200}$/.test(id) ? id : undefined;
}

async function readCompletionStream(body: ReadableStream<Uint8Array>, onChunk: (value: unknown) => void, touch: () => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lines: string[] = [];
  let frameLength = 0;
  let completed = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length > 256_000) throw new Error('SSE frame too large');
      for (let match = /\r\n|\n|\r(?!$)/.exec(buffer); match; match = /\r\n|\n|\r(?!$)/.exec(buffer)) {
        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        if (line.startsWith('data:')) {
          frameLength += line.length;
          if (frameLength > 256_000) throw new Error('SSE frame too large');
          lines.push(line.slice(5).replace(/^ /, ''));
        }
        if (line || !lines.length) continue;
        const data = lines.join('\n');
        lines = [];
        frameLength = 0;
        if (data.trim() === '[DONE]') return;
        const frame: unknown = JSON.parse(data);
        if (row(frame).error != null) throw new Error('SSE model error');
        touch();
        onChunk(frame);
        if (arrayHasFinish(row(frame).choices)) completed = true;
      }
      if (done) break;
    }
    if (!completed) throw new Error('SSE ended before completion');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function arrayHasFinish(choices: unknown) {
  return Array.isArray(choices) && choices.some(choice => typeof row(choice).finish_reason === 'string');
}

export function completion(options: HostOptions, observe?: (reply: unknown) => void): Complete {
  return async (target, payload, timeoutMs, stream) => {
    if (!botTargetSchema.safeParse(target).success) throw new HostError('BAD_REQUEST', '管家必须使用供应商的直连模型');
    const provider = requireProvider(options, target.model.split('/')[0]!);
    await checkScope(options, 'probe');
    const accounts = await readAccounts(options, provider);
    const pinned = target.accountPin ? resolveLiveAccount(accounts, target.accountPin, true) : undefined;
    const candidates = pinned ? [pinned] : accounts.filter(account => account.on);
    const matches = candidates.filter(account => account.provider === provider && account.models.includes(target.model));
    if (!matches.length) throw new HostError('NOT_FOUND', '此账号未提供所选直连模型');
    await checkProviderConfig(options, provider, 'probe', matches.some(account => account.kind === 'key'));
    const headers = new Headers({ ...botHeaders(), 'Content-Type': 'application/json' });
    if (pinned) headers.set('X-Magpie-Account', pinned.pin);
    const timeout = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => timeout.abort(), timeoutMs); };
    const signal = stream ? AbortSignal.any([timeout.signal, stream.signal]) : timeout.signal;
    touch();
    try {
      const response = await fetch(`${loopbackGateway(options.gatewayUrl)}/v1/chat/completions`, {
        method: 'POST', headers, body: JSON.stringify({ ...payload, model: target.model }), signal, proxy: false, redirect: 'error',
      });
      if (!response.ok) {
        void response.body?.cancel();
        const messages = (payload as { messages?: Array<{ content?: unknown }> }).messages;
        if ([400, 415, 422].includes(response.status) &&
            messages?.some(message => Array.isArray(message.content) && message.content.some(part => part?.type === 'image_url'))) {
          throw new BotUpstreamError('所选模型未接受图片，请检查主模型是否支持图片输入。', false);
        }
        throw new BotUpstreamError(`本机网关返回 HTTP ${response.status}，请检查所选模型`, response.status === 429 || response.status >= 500);
      }
      if (stream && response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
        await readCompletionStream(response.body, value => { observe?.(value); stream.chunk(value); }, touch);
        return;
      }
      const reply: unknown = await response.json();
      observe?.(reply);
      return reply;
    } catch (error) {
      if (error instanceof HostError) throw error;
      if (stream?.signal.aborted) throw stream.signal.reason;
      if (timeout.signal.aborted) throw new BotUpstreamError(`等待模型超过 ${Math.round(timeoutMs / 1000)} 秒`, true);
      throw new BotUpstreamError('未收到可读取的模型回复，请检查本机网关', false);
    } finally { clearTimeout(timer!); }
  };
}
