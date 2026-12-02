import type { Action, MagpieStateSnapshot, RpcErrorCode, RpcResult, TraceBatch } from '@magpie-mobile/protocol';

export interface MagpieHost {
  collect(mac: MagpieStateSnapshot['macInfo'], revision: number): Promise<MagpieStateSnapshot>;
  traces(): Promise<TraceBatch>;
  execute(action: Action): Promise<RpcResult>;
}
export class HostError extends Error {
  constructor(readonly code: RpcErrorCode, message: string) { super(message); }
}
