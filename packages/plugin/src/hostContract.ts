import type { Action, ActionParams, BotModel, MagpieStateSnapshot, RpcErrorCode, RpcResult, TraceBatch } from '@magpie-mobile/protocol';
import type { Complete } from './bot/agent';
import type { BotTrace } from './bot/advisor';
import type { BotCapabilities } from './bot/types';

export interface BotHost {
  models(): BotModel[];
  traces(): Promise<BotTrace[]>;
  complete: Complete;
  probe(params: ActionParams<'account.test'>): Promise<RpcResult>;
  capabilities: BotCapabilities;
}

export interface MagpieHost {
  usageOnly?: true;
  collect(mac: MagpieStateSnapshot['macInfo'], revision: number): Promise<MagpieStateSnapshot>;
  traces(): Promise<TraceBatch>;
  execute(action: Action): Promise<RpcResult>;
  bot?: BotHost;
}
export class HostError extends Error {
  constructor(readonly code: RpcErrorCode, message: string) { super(message); }
}
