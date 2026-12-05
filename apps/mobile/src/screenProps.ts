import type { ActionMethod, ActionParams, MagpieStateSnapshot, RpcResult, TraceBatch } from '@magpie-mobile/protocol';

export type RunAction = <M extends ActionMethod>(method: M, params: ActionParams<M>) => Promise<RpcResult>;
export interface ScreenProps {
  snapshot: MagpieStateSnapshot;
  traces: TraceBatch;
  run: RunAction;
  quotaFocus?: string;
  onQuotaNestedChange?: (nested: boolean) => void;
}
