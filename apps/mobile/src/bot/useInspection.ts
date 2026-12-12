import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useStore } from 'zustand';
import type { ModelTraceReportPage, ModelTraceRequest, ModelTraceResultStatus } from '@magpie-mobile/protocol';
import { CompanionRpcError } from '../companion';
import type { Companion } from '../companion';
import { shareUnchanged } from '../reconcile';
import { InspectionQueue, latestScheduled, mergePage, priority, reconcileAction, suggestedFilter, writeOp } from './inspection';
import type { Inspection, PendingAction, Preview, Results, Row, Scope, State } from './inspection';
import { modelTracePushConfigured } from '../quotaNotifications';

type Page = '首页' | '检测记录' | '发起检测' | '巡检设置' | '检测结果' | '已屏蔽账号' | '历史变化';
type Selection = { id: string; filter: ModelTraceResultStatus; explicit?: boolean };
const uncertain = new WeakMap<Companion, PendingAction>();
export function clearInspectionAction(companion: Companion) {
  uncertain.delete(companion);
}
const errorText = (error: unknown) => error instanceof Error ? error.message : '读取失败，请重试。';

export function useInspection(companion: Companion, initialRun?: string) {
  const [mac] = useState(() => companion.store.getState().activeMacId!);
  const online = useStore(companion.store, s => s.status === 'online' && s.activeMacId === mac);
  const [awake, setAwake] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', status => setAwake(status === 'active'));
    return () => subscription.remove();
  }, []);
  const connected = online && awake;
  const [page, go] = useState<Page>(initialRun ? '检测结果' : '首页');
  const [picker, pick] = useState<'账号' | '模型'>();
  const [detail, inspect] = useState<number>();
  const [selection, setSelection] = useState<Selection>({ id: initialRun ?? '', filter: 'all' });
  const [state, update] = useState<State>();
  const [stamp, setStamp] = useState(0);
  const [issue, problem] = useState('');
  const [syncIssue, syncProblem] = useState('');
  const [notice, notify] = useState('');
  const [epoch, refresh] = useState(0);
  const [manual, setManual] = useState<Scope>({ accountIds: null, models: [] });
  const [schedule, setSchedule] = useState<Inspection>();
  const [saved, setSaved] = useState<Inspection>();
  const [limit, setLimit] = useState<string>();
  const [savedLimit, setSavedLimit] = useState<number | null>();
  const [push, setPush] = useState<{ enabled: boolean; available: boolean }>();
  const [preview, setPreview] = useState<Preview>();
  const [catalog, setCatalog] = useState<Preview>();
  const [results, setResults] = useState<Results>();
  const [report, setReport] = useState<ModelTraceReportPage>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [paging, setPaging] = useState(false);
  const lock = useRef(false);
  const [checked, check] = useState<ReadonlySet<number>>(new Set());
  const queue = useMemo(() => connected ? new InspectionQueue(async input => {
    const s = companion.store.getState();
    if (s.activeMacId !== mac || s.status !== 'online') throw new Error('连接已切换');
    const result = await companion.run('modelTrace.request', input);
    if (!result.modelTrace) throw new Error('请在 Mac 开启模型指纹插件。');
    return result.modelTrace;
  }) : undefined, [companion, connected, mac]);
  const current = useRef(queue);
  useEffect(() => {
    current.current = queue;
    return () => { current.current = undefined; queue?.close(); };
  }, [queue]);
  const request = useCallback(async (input: ModelTraceRequest) => {
    if (!queue || current.current !== queue) throw new Error('正在重连');
    try {
      const result = await queue.request(input);
      if (current.current !== queue) throw new Error('连接已切换');
      return result;
    } catch (error) {
      if (current.current === queue && error instanceof CompanionRpcError && error.code === 'FORBIDDEN') {
        clearInspectionAction(companion); setLimit(undefined); setSavedLimit(undefined); setPush(undefined);
        update(undefined); setPreview(undefined); setResults(undefined); setReport(undefined); setCatalog(undefined);
        setSaved(undefined); setSchedule(undefined); setManual({ accountIds: null, models: [] });
        pick(undefined); inspect(undefined); check(new Set()); go('首页');
      }
      throw error;
    }
  }, [queue, companion]);

  const retry = useCallback(() => { problem(''); syncProblem(''); refresh(n => n + 1); }, []);
  const visible = !picker && !detail;
  const needsStatus = visible && (page === '首页' || page === '检测记录' || page === '已屏蔽账号' ||
    page === '检测结果' && selection.id === state?.active);
  const active = state?.active;
  useEffect(() => {
    if (!queue) { setChecking(true); return; }
    if (busy) return;
    let keep = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await request({ op: 'state' });
        if (!keep || !('version' in next)) return;
        update(old => shareUnchanged(old, next));
        setStamp(Date.now());
        const pending = uncertain.get(companion);
        if (pending) {
          const input = pending.input;
          if (input.op === 'inspection' || input.op === 'concurrency') {
            const actual = await request({ op: input.op });
            if (!keep) return;
            if ('cron' in actual) { setSaved(actual); setSchedule(actual); }
            if ('limit' in actual) { setSavedLimit(actual.limit); setLimit(actual.limit?.toString() ?? ''); }
          }
          if (uncertain.get(companion) === pending) {
            uncertain.delete(companion);
            problem('');
            notify(reconcileAction(pending, next));
          }
        }
        setChecking(false);
        syncProblem('');
        if (needsStatus) timer = setTimeout(load, next.active ? 4000 : 30000);
      } catch (error) {
        if (!keep) return;
        syncProblem(errorText(error));
        if (needsStatus) timer = setTimeout(load, 8000);
      }
    }
    if (checking || needsStatus || !state || uncertain.has(companion)) void load();
    return () => { keep = false; clearTimeout(timer); };
  }, [queue, request, needsStatus, epoch, companion, busy]);

  const scheduled = latestScheduled(state);
  const settings = page === '巡检设置';
  const full = !!state?.mobileControls && !state.readOnly;
  const scope = settings ? schedule : manual;
  useEffect(() => {
    if (!queue || !settings || !full) return;
    let keep = true;
    const fail = (err: unknown) => { if (keep) problem(errorText(err)); };
    void request({ op: 'inspection' }).then(v => {
      if (keep && 'cron' in v) { setSaved(v); setSchedule(old => old ?? v); }
    }).catch(fail);
    void request({ op: 'concurrency' }).then(v => {
      if (keep && 'limit' in v) { setSavedLimit(v.limit); setLimit(old => old ?? v.limit?.toString() ?? ''); }
    }).catch(fail);
    return () => { keep = false; };
  }, [queue, request, settings, full, epoch]);
  useEffect(() => {
    if (!queue || !settings || !modelTracePushConfigured) return;
    let keep = true;
    void queue.schedule(() => companion.run('modelTrace.pushStatus', {})).then(r => { if (keep) setPush(r.modelTracePush); })
      .catch(error => { if (keep) problem(errorText(error)); });
    return () => { keep = false; };
  }, [queue, settings, epoch, companion]);

  const canPick = !!state?.accountPicker;
  const accountIds = scope?.accountIds;
  const models = scope?.models;
  useEffect(() => {
    if (!queue || !models || (page !== '发起检测' && !settings) || settings && !full) return;
    let keep = true;
    setPreview(undefined);
    void request({ op: 'preview', includeAccounts: canPick || undefined, accountIds: canPick ? accountIds : undefined,
      ...(full ? { models } : { model: models[0] }) }).then(value => {
      if (!keep || !('providers' in value)) return;
      setPreview(value);
      if (value.accountOptions || !models.length) setCatalog(value);
    }).catch(error => { if (keep) problem(errorText(error)); });
    return () => { keep = false; };
  }, [queue, request, page, settings, full, canPick, accountIds, models, epoch]);

  const showResults = page === '检测结果';
  const reportId = !state?.resultViews || !visible && !detail ? undefined :
    page === '首页' ? scheduled?.id : page === '历史变化' || showResults && results?.run?.origin === 'scheduled' &&
      results.run.status !== 'running' ? selection.id : undefined;
  useEffect(() => {
    if (!queue || !reportId) return;
    let keep = true;
    void request({ op: 'inspectionReport', runId: reportId }).then(v => {
      if (keep && 'report' in v) setReport(old => old?.report?.runId === reportId && old.changes.length > v.changes.length ? old : v);
    }).catch(error => { if (keep) problem(errorText(error)); });
    return () => { keep = false; };
  }, [queue, request, reportId, epoch]);

  // Resolve private display labels only for a visible account list.
  const needsLabels = visible && (showResults || page === '历史变化' || page === '已屏蔽账号');
  useEffect(() => {
    if (!queue || !needsLabels || !canPick || catalog?.accountOptions || state?.readOnly) return;
    let keep = true;
    void request({ op: 'preview', includeAccounts: true }).then(v => {
      if (keep && 'accountOptions' in v) setCatalog(v);
    }).catch(() => { /* Rows already carry a fallback label. */ });
    return () => { keep = false; };
  }, [queue, request, needsLabels, canPick, catalog, state?.readOnly]);
  const names = useMemo(() => new Map(catalog?.accountOptions?.map(a => [a.id, a.label])), [catalog]);
  const views = state?.resultViews;
  const loadRows = useCallback(async (after?: number) => {
    const result = await request({ op: 'details', runId: selection.id, after,
      ...(views ? { resultStatus: selection.filter } : { status: selection.filter === 'mismatch' ? 'mismatch' : undefined }) });
    if (!('rows' in result)) throw new Error('批次返回格式有误。');
    if (!result.run) throw new Error('该批次已过保留期或不存在。');
    if (!views && result.rows.length === 60) result.nextAfter = result.rows.at(-1)?.id;
    return result;
  }, [request, selection, views]);
  const loaded = useRef(results);
  loaded.current = results;
  const visibleRow = useRef<number | undefined>(undefined);
  const trackVisible = useCallback(({ viewableItems }: { viewableItems: { item: Row }[] }) => {
    visibleRow.current = viewableItems[0]?.item.id;
  }, []);
  useEffect(() => {
    if (!queue || !state || !showResults || !visible) return;
    let keep = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const currentRows = loaded.current?.rows ?? [];
        const index = currentRows.findIndex(row => row.id === visibleRow.current);
        const after = index >= 60 ? currentRows[Math.floor(index / 60) * 60 - 1]?.id : undefined;
        const next = await loadRows();
        if (!keep) return;
        // A completed run can have its first abnormal row far beyond page one.
        // Open the highest-priority affected category once. An explicit filter wins.
        const suggested = !selection.explicit && !currentRows.length && suggestedFilter(next);
        if (suggested) {
          setSelection({ id: selection.id, filter: suggested, explicit: true });
          return;
        }
        setResults(old => mergePage(old, next));
        if (after && next.nextAfter) {
          const page = await loadRows(after);
          if (!keep) return;
          setResults(old => old && mergePage(old, page, after));
        }
        if (next.run?.status === 'running') timer = setTimeout(read, 4000);
      } catch (error) {
        if (keep) {
          problem(errorText(error));
          if (loaded.current?.run?.status === 'running') timer = setTimeout(read, 8000);
        }
      }
    }
    void read();
    return () => { keep = false; clearTimeout(timer); };
  }, [queue, !!state, showResults, visible, loadRows, epoch, selection]);
  const cursor = useRef(selection);
  cursor.current = selection;
  const moreLock = useRef(false);
  async function more() {
    if (!queue || moreLock.current) return;
    moreLock.current = true; setPaging(true);
    try {
      if (showResults && results?.nextAfter) {
        const v = await loadRows(results.nextAfter);
        if (selection === cursor.current) setResults(old => old && ({ ...old, nextAfter: v.nextAfter,
          rows: [...new Map([...old.rows, ...v.rows].map(row => [row.id,row])).values()] }));
      } else if (page === '历史变化' && report?.nextAfter) {
        const v = await request({ op: 'inspectionReport', runId: selection.id, after: report.nextAfter });
        if ('report' in v && selection === cursor.current) setReport(old => old?.report?.runId === selection.id
          ? { ...v, changes: [...old.changes, ...v.changes] } : old);
      }
    } catch (err) { problem(errorText(err)); }
    finally { moreLock.current = false; setPaging(false); }
  }
  function open(id: string, filter?: ModelTraceResultStatus, changes = false) {
    visibleRow.current = undefined;
    setSelection({ id, filter: filter ?? 'all', explicit: filter !== undefined }); setResults(undefined); check(new Set()); inspect(undefined);
    problem(''); go(changes ? '历史变化' : '检测结果');
  }
  const disabled = !queue || !state || checking || busy || !!state.readOnly || uncertain.has(companion);
  function act(fn: (send: typeof request) => Promise<void>) {
    if (disabled || lock.current || !queue || current.current !== queue) return;
    lock.current = true; setBusy(true); problem(''); notify('');
    const send: typeof request = async input => {
      if (!writeOp(input)) return request(input);
      if (current.current !== queue || companion.store.getState().activeMacId !== mac || AppState.currentState !== 'active') throw new Error('会话已断开');
      const targets = input.op === 'restore' ? input.accountIds : input.op === 'apply'
        ? results?.rows.filter(row => input.rowIds.includes(row.id)).map(row => row.accountId) ?? [] : [];
      const marker = { input, targets, previous: state?.history[0]?.id };
      uncertain.set(companion, marker);
      try {
        const result = await request(input);
        if (uncertain.get(companion) === marker) uncertain.delete(companion);
        return result;
      } catch (err) {
        if (uncertain.get(companion) === marker && err instanceof CompanionRpcError && err.code !== 'UNAVAILABLE') uncertain.delete(companion);
        throw err;
      }
    };
    void fn(send).catch(err => problem(errorText(err))).finally(() => {
      lock.current = false; setBusy(false); setChecking(true); refresh(n => n + 1);
    });
  }
  const rows = useMemo(() => (results?.rows ?? []).map(row => {
    const name = names.get(row.accountId);
    return name && name !== row.label ? { ...row, label: name } : row;
  }).sort((a,b) => priority(a) - priority(b)), [results?.rows, names]);
  return { page, go, picker, pick, detail, inspect, selection, state, stamp, issue: issue || syncIssue, notice, notify, retry, connected,
    names, manual, setManual, schedule, setSchedule, saved, limit, setLimit, savedLimit, push, preview, setPreview, catalog, scope,
    busy, checking, disabled, full, checked, check, scheduled, active, rows, results, report: report?.report?.runId === reportId ? report : undefined,
    more, paging, open, act, trackVisible };
}
