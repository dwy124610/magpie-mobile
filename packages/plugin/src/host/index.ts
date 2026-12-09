import type { MagpieHost } from '../hostContract';
import type { HostOptions } from './access';
import { botHeaders, completion, replyId } from './botHost';
import { createCollector } from './collector';
import { executeAccountTest } from './executeGateway';
import { createExecutor } from './executor';

export function createMagpieHost(options: HostOptions): MagpieHost & Pick<ReturnType<typeof createCollector>, 'readUsage' | 'desktopQuotas' | 'desktopQuotaUsage' | 'desktopSubscriptionFilter'> {
  const responseIds = new Set<string>();
  const observe = (reply: unknown) => {
    const id = replyId(reply);
    if (!id) return;
    responseIds.add(id);
    if (responseIds.size > 200) responseIds.delete(responseIds.values().next().value!);
  };
  const { collect, traces, botModels, botTraces, quotaUsage, readUsage,
    desktopQuotas, desktopQuotaUsage, desktopSubscriptionFilter } = createCollector(options, responseIds);
  const executor = createExecutor(options);
  const unrestricted = options.allowedProvider === undefined;
  return {
    collect, traces, readUsage, desktopQuotas, desktopQuotaUsage, desktopSubscriptionFilter,
    execute: action => action.method === 'quota.usage' ? quotaUsage(action.params) : executor.execute(action),
    bot: {
      models: botModels, traces: botTraces, complete: completion(options, observe),
      probe: params => executeAccountTest(options, params, { headers: botHeaders(), observe }),
      capabilities: {
        pools: unrestricted && !!options.adminKey, autoReset: unrestricted, checkin: unrestricted, groups: unrestricted && !!options.adminKey,
        profiles: unrestricted, slots: unrestricted, reset: unrestricted && options.adminKey ? 'generic' : 'none',
      },
    },
  };
}
