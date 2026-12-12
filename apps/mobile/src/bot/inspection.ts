import { shareUnchanged } from '../reconcile';
import type { ModelTraceReply, ModelTraceRequest, ModelTraceResultStatus, ModelTraceRun } from '@magpie-mobile/protocol';

export type State = Extract<ModelTraceReply, { version: 1 }>;
export type Preview = Extract<ModelTraceReply, { providers: string[] }>;
export type Results = Extract<ModelTraceReply, { rows: unknown[] }>;
export type Row = Results['rows'][number];
export type Inspection = Extract<ModelTraceReply, { cron: string }>;
export type Scope = Pick<Inspection, 'models' | 'accountIds'>;
export type Read = (input: ModelTraceRequest) => Promise<ModelTraceReply>;

export const latestScheduled = (state?: State) => state?.latestScheduled ??
  state?.history.find(item => item.origin === 'scheduled' && item.status !== 'running');

export function resultKind(row: Row, disabled = false): ModelTraceResultStatus {
  if (row.resultStatus) return row.resultStatus;
  if (/^luna_(timeout|request_error|http_)/.test(row.reason ?? '') || row.status === 'mismatch' &&
    row.evidence?.length === 2 && row.evidence.every(item => /^gpt-[\d.]+-luna$/.test(item.accepted ?? ''))) return 'luna';
  if (disabled && (row.status === 'match' || row.status === 'mismatch')) return 'non_luna';
  if (disabled && row.status === 'unsupported') return 'recheck_unavailable';
  return row.status;
}
export const labels: Record<ModelTraceResultStatus,string> = {
  all: '全部', luna: 'Luna', review: '待复核', mismatch: '建议屏蔽', failed: '失败', match: '正常',
  pending: '排队中', running: '检测中', interrupted: '已中断', cancelled: '已停止', unsupported: '未收录',
  non_luna: '已验证非 Luna', recheck_unavailable: '无法复检',
};
export const runLabels: Record<ModelTraceRun['status'], string> = {
  completed: '已完成', failed: '失败', running: '检测中', cancelled: '已停止', interrupted: '已中断',
};
export function priority(row: Row) {
  const status = resultKind(row);
  return status === 'luna' ? 0 : status === 'mismatch' ? 1 : status === 'review' ? 2 : status === 'failed' ? 3 : 4;
}
export const writeOp = (r: ModelTraceRequest) => {
  switch (r.op) {
    case 'state': case 'preview': case 'details': case 'inspectionReport': return false;
    case 'concurrency': return r.limit !== undefined;
    case 'inspection': return r.cron !== undefined || r.models !== undefined || r.accountIds !== undefined;
    case 'guardConfig': return r.enabled !== undefined;
    default: return true;
  }
};

// A queue belongs to a single authenticated connection. Never replay a queued
// write on a replacement connection, even when the Mac identifier is unchanged.
export class InspectionQueue {
  private active = 0;
  private reads = new Map<string, Promise<ModelTraceReply>>();
  private pending: Array<{ start(): void; cancel(): void }> = [];
  private closed = false;
  constructor(private call: Read) {}
  close() {
    this.closed = true;
    this.cancelReadsAndWrites();
  }
  private cancelReadsAndWrites() {
    for (const job of this.pending.splice(0)) job.cancel();
    this.reads.clear();
  }
  private pump() {
    while (!this.closed && this.active < 2 && this.pending.length) this.pending.shift()!.start();
  }
  request: Read = input => {
    if (this.closed) return Promise.reject(new Error('会话已断开'));
    const write = writeOp(input);
    const key = JSON.stringify(input);
    const existing = this.reads.get(key);
    if (!write && existing) return existing;
    if (write) this.reads.clear();
    const task = this.schedule(() => this.call(input), write);
    if (!write) {
      this.reads.set(key, task);
      const clear = () => { if (this.reads.get(key) === task) this.reads.delete(key); };
      void task.then(clear, clear);
    }
    return task;
  };
  schedule<T>(work: () => Promise<T>, write = false): Promise<T> {
    if (this.closed) return Promise.reject(new Error('会话已断开'));
    return new Promise<T>((resolve, reject) => {
      const job = {
        cancel: () => reject(new Error('会话已断开')),
        start: () => {
          this.active++;
          void work().then(resolve, reject).finally(() => {
            this.active--;
            this.pump();
          });
        },
      };
      if (write) this.pending.unshift(job); else this.pending.push(job);
      this.pump();
    });
  }
}

export type PendingAction = {
  input: ModelTraceRequest;
  previous?: string;
  targets: string[];
};
export function reconcileAction({ input, previous, targets }: PendingAction, next: State): string {
  const unknown = '未确认上次操作结果，请在 Mac 核对。未自动重发。';
  switch (input.op) {
    case 'start': case 'rerun': {
      const run = next.active ?? next.history[0]?.id;
      return run && run !== previous && next.history.some(item => item.id === run && item.origin === 'manual')
        ? '发现新的手动检测批次，请核对检测记录。未自动重发。' : unknown;
    }
    case 'apply': case 'restore': {
      const blocked = new Set(next.blocked.map(item => item.accountId));
      if (!targets.length) return unknown;
      const count = targets.filter(id => blocked.has(id) === (input.op === 'apply')).length;
      return '已核对所选账号，' + count + ' / ' + targets.length + (input.op === 'apply' ? ' 已屏蔽。' : ' 不在屏蔽列表。') + '未自动重发。';
    }
    case 'guardStop':
      return next.guardHistory?.find(item => item.id === input.caseId)?.stage === 'off' ? 'Mac 已确认停用该账号。' : unknown;
    case 'cancel':
      return next.history.find(item => item.id === input.runId)?.status === 'cancelled' ? 'Mac 已确认停止检测。' : unknown;
    case 'guardConfig': return next.guardEnabled === input.enabled ? '已核对 Luna 复核开关。' : unknown;
    case 'schedule': return next.scheduled === input.enabled ? '已核对定时巡检开关。' : unknown;
    default: return '已重新读取 Mac 设置，请核对上次操作。未自动重发。';
  }
}


export function suggestedFilter(next: Results) {
  if (!next.nextAfter || next.run?.status === 'running') return;
  const highest = (['luna','mismatch','review','failed'] as const).find(status =>
    next.resultOptions?.some(option => option.status === status && option.count));
  if (highest && !next.rows.some(row => resultKind(row) === highest)) return highest;
}

export function mergePage(old: Results | undefined, next: Results, after = 0): Results {
  if (!old || old.run?.id !== next.run?.id) return next;
  const prefix = after ? old.rows.filter(row => row.id <= after) : [];
  const lastId = next.rows.at(-1)?.id ?? after;
  const tail = next.nextAfter ? old.rows.filter(row => row.id > lastId) : [];
  return shareUnchanged(old, { ...old, ...next, rows: [...prefix, ...next.rows, ...tail],
    nextAfter: tail.length ? old.nextAfter : next.nextAfter });
}
