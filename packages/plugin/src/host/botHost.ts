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

export function completion(options: HostOptions, observe?: (reply: unknown) => void): Complete {
  return async (target, payload, timeoutMs) => {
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
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(`${loopbackGateway(options.gatewayUrl)}/v1/chat/completions`, {
        method: 'POST', headers, body: JSON.stringify({ ...payload, model: target.model }), signal, proxy: false, redirect: 'error',
      });
      if (!response.ok) {
        void response.body?.cancel();
        throw new BotUpstreamError(`本机网关返回 HTTP ${response.status}，请检查所选模型`, response.status === 429 || response.status >= 500);
      }
      const reply: unknown = await response.json();
      observe?.(reply);
      return reply;
    } catch (error) {
      if (error instanceof HostError) throw error;
      if (signal.aborted) throw new BotUpstreamError(`等待模型超过 ${Math.round(timeoutMs / 1000)} 秒`, true);
      throw new BotUpstreamError('未收到可读取的模型回复，请检查本机网关', false);
    }
  };
}
