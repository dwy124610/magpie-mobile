import { isBotAction, parseAction } from '@magpie-mobile/protocol';
import type { Action, RpcResult } from '@magpie-mobile/protocol';
import { Serial } from '../atomic';
import { HostError } from '../hostContract';
import type { MagpieHost } from '../hostContract';
import type { HostOptions } from './access';
import { executeAccountTest, executeQuotaRefresh, executeSeatUnrest, executeSpendReset } from './executeGateway';
import { executeProfileDelete, executeSetAutoReset } from './executeFiles';
import { executeAccountUpdate, executeAddApiKey, executePoolAndPolicy, executeProviderModels } from './executeAdmin';
import { executeGroupCreate, executeGroupDelete, executeGroupUpdate } from './executeGroups';
import { executeAgentEffort, executeAgentModel, executeCheckin, executeProfileCLI } from './executeCli';
import { executeAgentServiceTier } from './nativeWeb';

export function createExecutor(options: HostOptions): Pick<MagpieHost, 'execute'> {
  const serial = new Serial();
  return {
    execute(input: Action): Promise<RpcResult> {
      return serial.run(async () => {
        const action = parseAction(input.method, input.params);
        if (!action || isBotAction(action)) throw new HostError('BAD_REQUEST', '操作参数不正确');
        try {
          switch (action.method) {
            case 'account.test': return await executeAccountTest(options, action.params);
            case 'quota.refresh': return await executeQuotaRefresh(options, action.params);
            case 'quota.spendReset': return await executeSpendReset(options, action.params);
            case 'quota.setAutoReset': return await executeSetAutoReset(options, action.params);
            case 'profile.delete': return await executeProfileDelete(options, action.params);
            case 'agent.setModel': return await executeAgentModel(options, action.params);
            case 'agent.setEffort': return await executeAgentEffort(options, action.params);
            case 'agent.setServiceTier': return await executeAgentServiceTier(options, action.params);
            case 'profile.apply': return await executeProfileCLI(options, 'use', action.params);
            case 'profile.saveCurrent': return await executeProfileCLI(options, 'save', action.params);
            case 'seat.unrest': return await executeSeatUnrest(options, action.params);
            case 'group.create': return await executeGroupCreate(options, action.params);
            case 'group.update': return await executeGroupUpdate(options, action.params);
            case 'group.delete': return await executeGroupDelete(options, action.params);
            case 'account.checkin': return await executeCheckin(options, action.params);
            case 'provider.setPoolAndPolicy': return await executePoolAndPolicy(options, action.params);
            case 'provider.models.get':
            case 'provider.models.set': return await executeProviderModels(options, action.params);
            case 'account.update': return await executeAccountUpdate(options, action.params);
            case 'provider.addApiKey': return await executeAddApiKey(options, action.params);
            case 'subscriptions.status':
            case 'subscriptions.read':
            case 'subscriptions.pushTicket':
            case 'subscriptions.push':
            case 'connection.probe':
            case 'state.getNow':
            case 'quota.usage':
            case 'trace.subscribe':
            case 'trace.unsubscribe':
            case 'device.unbindSelf':
            case 'modelTrace.pushStatus':
            case 'modelTrace.pushTicket':
            case 'modelTrace.push':
            case 'modelTrace.summary':
            case 'modelTrace.request':
            case 'arena.request':
              throw new HostError('BAD_REQUEST', '此操作必须由移动端连接处理');
          }
        } catch (error) {
          // The bridge sends HostError to the phone. Never reflect arbitrary
          // OS errors, fetch exceptions, credentials, or provider responses.
          if (error instanceof HostError) throw error;
          throw new HostError('HOST_ERROR', '本机 Magpie 未完成操作，请稍后再试');
        }
      });
    },
  };
}
