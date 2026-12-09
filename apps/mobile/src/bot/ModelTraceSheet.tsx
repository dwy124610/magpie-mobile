import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useStore } from 'zustand';
import type { ModelTraceReply, ModelTraceRequest, ModelTraceSummary, ModelTraceRun, ModelTraceResultStatus, ModelTraceResultOption } from '@magpie-mobile/protocol';
import type { Companion } from '../companion';
import { Button, Card, Chip, Field, Label, Segmented, Sheet } from '../ui';
import { ChoiceRow } from '../screens/ScreenModelPicker';
import { modelTracePushConfigured, setQuotaNotifications } from '../quotaNotifications';
import { ModelTraceAccountPicker } from './ModelTraceAccountPicker';
import { ModelTraceReportCard } from './ModelTraceReportCard';

type State = Extract<ModelTraceReply, { version: 1 }>;
type Preview = Extract<ModelTraceReply, { providers: string[] }>;
type Row = Extract<ModelTraceReply, { rows: unknown[] }>['rows'][number];
type Inspection = Extract<ModelTraceReply, { cron: string }>;
const tabs = ['检测', '结果', '巡检设置'];
const actionRow = { flexDirection: 'row', gap: 8, flexWrap: 'wrap' } as const;
function confirmStop(label: string) {
  return new Promise<boolean>(resolve => {
    Alert.alert('停用账号', `${label}\n停用后，该账号的所有模型将暂停参与正常路由。`, [
      { text: '取消', style: 'cancel', onPress: () => resolve(false) },
      { text: '确认停用', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}
const label: Record<Row['status'], string> = {
  pending: '检测中', match: '与参考一致', mismatch: '建议屏蔽', review: '待复核',
  failed: '检测失败', unsupported: '未收录', cancelled: '已停止', interrupted: '已中断',
};
const reason: Record<string, string> = {
  timeout: '请求超时', rate_limited: '供应商限流', invalid_sample: '有效数字样本不足',
  route_unverified: '未确认命中目标', repeat_unconfirmed: '复测未确认差异', not_in_bank: '参考库未覆盖',
  below_absolute_probability_floor: '相似度不足', gateway_unavailable: '网关暂不可用',
  host_restarted: 'Magpie 已重启', cancelled: '手动停止',
};
const lunaReason = (value: string | null) => value === 'luna_timeout' ? '请求达到 120 秒'
  : value === 'luna_request_error' ? '模型请求报错' : value?.startsWith('luna_http_') ? 'HTTP ' + value.slice(10) : '';
const describeReason = (value: string | null) => lunaReason(value) || (value ? reason[value] : undefined);
const expired = '该巡检批次已过保留期或不存在。';
const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const at = (time: number) => clock.format(time);

export function ModelTraceSummaryCard({ companion }: { companion: Companion }) {
  const [summary, setSummary] = useState<ModelTraceSummary>();
  useEffect(() => {
    let gone = false;
    async function read() {
      const result = await companion.run('modelTrace.summary', {}).catch(() => null);
      if (!gone) setSummary(result?.modelTraceSummary);
    }
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => { gone = true; clearInterval(timer); };
  }, [companion]);
  if (!summary?.available) return null;
  return <Card>
    <Label weight="bold">模型指纹巡检</Label>
    <Label tone="muted" size={13}>{summary.at === null ? '暂无巡检记录' : `${at(summary.at)} · ${summary.total} 个组合`}</Label>
    {summary.at !== null && <Label tone={summary.anomalies ? 'warning' : 'muted'}>异常组合 {summary.anomalies}</Label>}
  </Card>;
}

export function ModelTraceSheet({ companion, initialRun, onClose }: {
  companion: Companion; initialRun?: string; onClose(): void;
}) {
  const online = useStore(companion.store, value => value.status === 'online');
  const [tab, setTab] = useState(initialRun ? '结果' : '检测');
  const [state, setState] = useState<State>();
  const [preview, setPreview] = useState<Preview>();
  const [model, setModel] = useState<string>();
  const [models, setModels] = useState<string[]>();
  const [accountIds, setAccountIds] = useState<string[] | null>();
  const [catalog, setCatalog] = useState<Preview>();
  const [pickModel, setPickModel] = useState(false);
  const [pickAccounts, setPickAccounts] = useState(false);
  const [runId, setRunId] = useState(initialRun);
  const [run, setRun] = useState<ModelTraceRun>();
  const [rows, setRows] = useState<Row[]>([]);
  const [filter, setFilter] = useState<ModelTraceResultStatus>('all');
  const [resultOptions, setResultOptions] = useState<ModelTraceResultOption[]>([]);
  const [nextRows, setNextRows] = useState<number | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [inspection, setInspection] = useState<Inspection>();
  const [cron, setCron] = useState<string>();
  const [limit, setLimit] = useState<string>();
  const [savedLimit, setSavedLimit] = useState<number | null>();
  const [push, setPush] = useState<{ available: boolean; enabled: boolean }>();
  const request = useCallback(async (input: ModelTraceRequest) => {
    const result = (await companion.run('modelTrace.request', input)).modelTrace;
    if (!result) throw new Error('请在已配对的电脑安装并运行模型指纹插件。');
    return result;
  }, [companion]);
  const actionLock = useRef(false);
  const readEpoch = useRef(0);
  const lastFinished = useRef('');

  const readState = useCallback(async (chosen?: string, kind: ModelTraceResultStatus = 'all', after?: number, poll = false) => {
    const generation = ++readEpoch.current;
    const value = await request({ op: 'state' });
    if (!('version' in value) || generation !== readEpoch.current) return;
    setState(value);
    const selected = chosen ?? value.active ?? value.history[0]?.id;
    if (!selected) return;
    const key = selected + '/' + kind;
    if (poll && lastFinished.current === key) return;
    const result = await request({ op: 'details', runId: selected, after,
      ...(value.resultViews ? { resultStatus: kind } : { status: kind === 'mismatch' ? 'mismatch' : undefined }) });
    if (!('rows' in result) || generation !== readEpoch.current) return;
    lastFinished.current = result.run && result.run.status !== 'running' ? key : '';
    setRun(result.run ?? undefined);
    if (!result.run) setProblem(expired);
    else setProblem(current => current === expired ? '' : current);
    if (!after) setResultOptions(result.resultOptions ?? []);
    setNextRows(result.nextAfter ?? null);
    setRows(previous => after ? [...previous, ...result.rows.filter(row => !previous.some(other => other.id === row.id))] : result.rows);
  }, [request]);

  const blockedKey = state?.blocked.map(account => account.accountId).join(',') ?? '';
  const accountPicker = state?.accountPicker === true;
  const canScan = Boolean(state && !state.readOnly);
  const full = state?.mobileControls === true;
  const active = state?.active;
  const modelScope = full ? models : undefined;
  const disabled = busy || !online;
  useEffect(() => {
    if (!online || !canScan) return;
    let keep = true;
    setPreview(undefined);
    void request({ op: 'preview', model, models: modelScope, includeAccounts: accountPicker || undefined, accountIds }).then(value => {
      if (!keep || !('providers' in value)) return;
      setPreview(value);
      if (value.accountOptions || !model) setCatalog(value);
      if (value.accountOptions && accountIds === undefined) {
        setAccountIds(value.selectedAccountIds ?? value.accountOptions.map(account => account.id));
      }
    })
      .catch(error => { if (keep) setProblem(error.message); });
    return () => { keep = false; };
  }, [accountIds, accountPicker, active, blockedKey, canScan, model, modelScope, online, request]);
  useEffect(() => {
    if (!online) return;
    let pending = false;
    let keep = true;
    const poll = () => {
      if (pending || actionLock.current) return;
      pending = true;
      void readState(runId, filter, undefined, true).catch(error => { if (keep) setProblem(error.message); })
        .finally(() => { pending = false; });
    };
    poll();
    const timer = setInterval(poll, active ? 4_000 : 30_000);
    return () => { keep = false; clearInterval(timer); };
  }, [runId, filter, readState, active, online]);
  useEffect(() => {
    if (!online || !full) return;
    let keep = true;
    void request({ op: 'inspection' }).then(value => {
      if (!keep || !('cron' in value)) return;
      setInspection(value);
      setCron(current => current ?? value.cron);
      setModels(current => current ?? value.models);
    }).catch(error => { if (keep) setProblem(error.message); });
    return () => { keep = false; };
  }, [full, online, request]);
  useEffect(() => {
    if (!online || !full || tab !== '巡检设置' || savedLimit !== undefined) return;
    let keep = true;
    void request({ op: 'concurrency' }).then(value => {
      if (!keep || !('limit' in value)) return;
      setSavedLimit(value.limit);
      setLimit(value.limit?.toString() ?? '');
    }).catch(error => { if (keep) setProblem(error.message); });
    return () => { keep = false; };
  }, [full, online, request, savedLimit, tab]);
  useEffect(() => {
    let keep = true;
    if (online && modelTracePushConfigured) void companion.run('modelTrace.pushStatus', {}).then(value => {
      if (keep) setPush(value.modelTracePush);
    }).catch(() => {});
    return () => { keep = false; };
  }, [companion, online]);

  function act(action: () => Promise<void>) {
    if (actionLock.current || !online) return;
    actionLock.current = true;
    setBusy(true);
    setProblem('');
    setNotice('');
    void action().catch(error => setProblem(error.message)).finally(() => { actionLock.current = false; setBusy(false); });
  }
  function selectBatch(id: string, status: ModelTraceResultStatus = 'all') {
    if (id !== run?.id) setRun(undefined);
    if (id !== run?.id || status !== filter) { setRows([]); setNextRows(null); }
    setRunId(id);
    setFilter(status);
    setChecked(new Set());
    lastFinished.current = '';
    setTab('结果');
  }
  function start(input: Extract<ModelTraceRequest, { op: 'start' }>) {
    act(async () => {
      const next = await request(input);
      if ('runId' in next && next.runId) {
        selectBatch(next.runId);
        await readState(next.runId);
      } else throw new Error('未收到批次编号，请刷新后确认。');
    });
  }
  function choose(id: number) {
    setChecked(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function block(selected: Row[]) {
    if (!run) return;
    act(async () => {
      let stopped = 0, failed = 0;
      const unique = new Map(selected.map(row => [row.accountId, row]));
      try {
        for (const row of unique.values()) {
          if (!await confirmStop(accountLabels.get(row.accountId) ?? row.label)) break;
          const result = await request({ op: 'apply', runId: run.id, rowIds: [row.id], confirmed: true });
          if ('results' in result && result.results[0]?.status === 'blocked') stopped++;
          else failed++;
        }
        if (stopped || failed) setNotice(`已确认屏蔽 ${stopped} 个账号，${failed} 项需核查。`);
      } finally {
        setChecked(new Set());
        await readState(run.id, filter);
      }
    });
  }
  const actionable = full && run && run.status !== 'running' && run.mode !== 'disabled'
    ? rows.filter(row => row.provider === 'codex' && !!row.expected) : [];
  const candidates = actionable.filter(row => row.status === 'mismatch' && !row.blocked);
  const selectedReview = actionable.filter(row => row.status === 'review' && checked.has(row.id));
  const selectedBlocks = candidates.filter(row => checked.has(row.id));
  const appliedCount = new Set(selectedBlocks.map(row => row.accountId)).size;
  const latest = state?.history.find(item => item.origin === 'scheduled' && item.status !== 'running');
  const hasProblems = !state?.resultViews && latest && (latest.counts.mismatch || latest.counts.failed || latest.counts.interrupted || latest.status === 'failed');
  const accountLabels = useMemo(() => new Map((catalog?.accountOptions ?? []).map(item => [item.id, item.label])), [catalog]);
  const inspectionReport = state?.resultViews && run?.origin === 'scheduled'
    ? <ModelTraceReportCard key={run.id} run={run} request={request} format={at} reason={describeReason} accounts={accountLabels} /> : null;
  const openedReport = Boolean(initialRun && run?.id === initialRun);
  const choices = full ? [...new Set([...(catalog?.modelOptions ?? []), ...(models ?? [])])].sort() : catalog?.models ?? [];
  const chosen = full ? models ?? [] : model ? [model] : [];
  const selectedCount = accountIds?.length ?? catalog?.selectedAccountIds?.length ?? catalog?.accountOptions?.length;
  const normalized = (value: string[] | null | undefined) => JSON.stringify(value ? [...value].sort() : null);
  const dirty = inspection && (cron?.trim() !== inspection.cron || normalized(models) !== normalized(inspection.models) ||
    normalized(accountIds) !== normalized(inspection.accountIds));
  return <Sheet title="模型指纹" onClose={onClose} scrollKey={tab}
    header={<Segmented values={tabs} selected={tab} onChange={setTab} />}
    footer={tab === '检测' && canScan && <Button testID="fingerprint-start" label={active ? '查看当前检测' : busy ? '正在发起…' : '开始检测'}
      disabled={disabled || (!active && (!preview?.supported || accountIds?.length === 0))}
      onPress={() => active ? selectBatch(active) : start({ op: 'start', model, models: modelScope, accountIds })} />}>
    {!online && <Label tone="warning">等待连接配对的 Mac。</Label>}
    {(problem || notice) && <View accessibilityLiveRegion="polite"><Label tone={problem ? 'warning' : 'success'}>{problem || notice}</Label></View>}
    {!state && online && !problem && <Label tone="muted">正在读取检测状态…</Label>}
    {online && (state?.readOnly || problem) && <Button label="刷新检测状态" variant="secondary" disabled={busy}
      onPress={() => act(() => readState(runId, filter))} />}
    {tab === '检测' && state && (canScan ? <>
      <Card>
        <Label tone="muted" size={13}>检测官方 ChatGPT 订阅账号。</Label>
        {accountPicker && <ChoiceRow label="检测账号" caption={selectedCount === undefined ? '正在读取…' : `已选 ${selectedCount} 个`}
          disclosure testID="fingerprint-account-picker" onPress={() => setPickAccounts(value => !value)} />}
        {pickAccounts && catalog?.accountOptions && <ModelTraceAccountPicker accounts={catalog.accountOptions}
          selection={accountIds ?? catalog.selectedAccountIds ?? null} onChange={ids => { setPreview(undefined); setAccountIds(ids); }} disabled={disabled} />}
        <ChoiceRow label="验证模型" caption={chosen.length ? chosen.join('、') : '全部模型'} disclosure testID="fingerprint-model-picker"
          onPress={() => setPickModel(value => !value)} />
        {pickModel && <>
          <ChoiceRow label="全部模型" selected={!chosen.length} disabled={disabled}
            onPress={() => { if (chosen.length) setPreview(undefined); if (full) setModels([]); else setModel(undefined); }} />
          {choices.map(item => <ChoiceRow key={item} label={item} selected={chosen.includes(item)} disabled={disabled}
            testID={'fingerprint-model-' + item} onPress={() => {
              if (full) { setPreview(undefined); setModels(chosen.includes(item) ? chosen.filter(value => value !== item) : [...chosen, item]); }
              else { if (model !== item) setPreview(undefined); setModel(item); setPickModel(false); }
            }} />)}
        </>}
        <Label tone="muted" size={13}>{preview
          ? `${preview.accounts} 个账号 · ${preview.supported}/${preview.total} 个组合有参考指纹 · 首测 ${preview.supported * 3} 条请求`
          : '正在读取可检测范围…'}</Label>
      </Card>
      {state.disabledRecheck && <Card>
        <Button testID="fingerprint-recheck-disabled" variant="secondary" label="复检未启用账号" disabled={disabled || !!active}
          onPress={() => start({ op: 'start', mode: 'disabled' })} />
        <Label tone="muted" size={13}>复检所有未启用的官方 ChatGPT 订阅。自动隔离的账号验证通过后可恢复。</Label>
      </Card>}
    </> : <Card>
      <Label weight="bold">当前连接可查看报告</Label>
      <Label tone="muted" size={13}>在配对 Mac 的模型指纹插件中开启手机操作桥接，再刷新此页。</Label>
      <Button label="查看检测结果" variant="secondary" onPress={() => setTab('结果')} />
    </Card>)}
    {tab === '巡检设置' && state && <>
      {full ? <>
        <Card>
          <Field label="巡检时间（北京时间）" placeholder="五字段 Cron，留空关闭" testID="fingerprint-cron" value={cron ?? ''} onChangeText={setCron} />
          <Label tone="muted" size={13}>保存时使用「检测」页选中的账号和模型。</Label>
          <Button label={busy ? '正在保存…' : '保存巡检设置'} testID="fingerprint-schedule" disabled={disabled || !dirty || !preview}
            onPress={() => act(async () => {
              const value = await request({ op: 'inspection', cron: cron?.trim() ?? '', models: models ?? [], accountIds });
              if (!('cron' in value)) throw new Error('未确认巡检设置已保存。');
              setInspection(value); setCron(value.cron); setNotice('巡检设置已保存。'); await readState(runId, filter);
            })} />
        </Card>
        <Card>
          <Field label="并发账号上限" placeholder="默认 6" keyboardType="number-pad" testID="fingerprint-limit"
            value={limit ?? ''} onChangeText={setLimit} />
          <Button label="保存并发设置" variant="secondary" disabled={disabled || savedLimit === undefined ||
            !/^[1-6]?$/.test(limit ?? '') || (limit ?? '') === (savedLimit?.toString() ?? '')} onPress={() => act(async () => {
              const value = await request({ op: 'concurrency', limit: limit ? Number(limit) : null });
              if (!('limit' in value)) throw new Error('未确认并发设置已保存。');
              setSavedLimit(value.limit); setLimit(value.limit?.toString() ?? ''); setNotice('并发设置已保存。');
            })} />
        </Card>
        <Card>
          <Label weight="bold">Luna 异常复核</Label>
          {!state.manage && <Label tone="muted" size={13}>请在 Mac 为指纹插件配置本机管理网关键。</Label>}
          <Button label={state.guardEnabled ? '关闭异常复核' : '启用异常复核'} variant="secondary"
            disabled={disabled || (!state.manage && !state.guardEnabled)} onPress={() => act(async () => {
              await request({ op: 'guardConfig', enabled: !state.guardEnabled }); await readState(runId, filter);
            })} />
          {state.guardHistory?.filter(item => item.stage === 'pending_off' && state.guardEnabled).map(item => {
            const who = item.accountId && accountLabels.get(item.accountId) || item.label;
            return <View key={item.id} style={{ gap: 6 }}>
              <Label>{who}</Label><Label tone="muted" size={13}>{item.detail}</Label>
              <Button label="停用账号" variant="danger" disabled={disabled || !state.manage || !!active} onPress={() => act(async () => {
                if (!await confirmStop(who)) return;
                const value = await request({ op: 'guardStop', caseId: item.id, confirmed: true });
                setNotice('stopped' in value && value.stopped ? '账号已停用。' : '未能确认停用，请核对本机状态。');
                await readState(runId, filter);
              })} />
            </View>;
          })}
          {state.guardHistory?.slice(-3).reverse().filter(item => Number.isFinite(Date.parse(item.at))).map(item =>
            <Label key={item.id} tone="muted" size={13}>{at(Date.parse(item.at))} · {item.label} · {item.detail}</Label>)}
        </Card>
      </> : <Card>
        <Label tone="muted">巡检时间在 Mac 上设置。</Label>
        {canScan && <Button variant="secondary" testID="fingerprint-schedule" label={state.scheduled ? '暂停定时巡检' : '启用定时巡检'}
          disabled={disabled} onPress={() => act(async () => { await request({ op: 'schedule', enabled: !state.scheduled }); await readState(runId, filter); })} />}
      </Card>}
      <Card>
        {push?.available ? <Button variant="secondary" label={push.enabled ? '关闭手机巡检推送' : '开启手机巡检推送'}
          disabled={disabled} testID="fingerprint-push"
          onPress={() => act(async () => { await setQuotaNotifications(companion, !push.enabled, 'modeltrace');
            setPush((await companion.run('modelTrace.pushStatus', {})).modelTracePush); })} /> :
          <Label size={13} tone="muted">手机后台推送需要桌面与中继配置。</Label>}
      </Card>
    </>}
    {tab === '结果' && state && <>
      {active && <Card>
        <Label weight="bold">正在检测</Label>
        <Label size={13} tone="muted">{state.progress?.total
          ? `${state.progress.completed}/${state.progress.total} 已处理 · ${state.progress.running} 项检测中` : '正在准备检测范围…'}</Label>
        <View style={actionRow}>
          {active !== run?.id && <Chip label="查看当前批次" onPress={() => selectBatch(active)} />}
          {canScan && <Chip label="停止检测" tone="danger" testID="fingerprint-cancel" disabled={disabled} onPress={() => act(async () => {
            await request({ op: 'cancel', runId: active }); await readState(runId, filter);
          })} />}
        </View>
      </Card>}
      {openedReport && inspectionReport}
      {hasProblems ? <Card>
        <Label weight="bold">巡检有待处理结果</Label>
        <Label size={13} tone="warning">{at(latest.finishedAt ?? latest.startedAt)} · {latest.counts.mismatch} 个组合建议屏蔽 · {latest.counts.failed + latest.counts.interrupted} 个检测未完成</Label>
        <Button testID="fingerprint-review-alert" variant="secondary" label="查看巡检" onPress={() =>
          selectBatch(latest.id, latest.counts.mismatch ? 'mismatch' : 'all')} />
      </Card> : null}
      {state.history.length > 0 && <Card>
        <Label weight="bold">最近批次</Label>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {state.history.map(item => <Chip key={item.id} label={`${at(item.startedAt).slice(5)} ${item.mode === 'disabled' ? '未启用复检' : item.origin === 'scheduled' ? '巡检' : '手动'}`}
            selected={item.id === run?.id} onPress={() => selectBatch(item.id)} />)}
        </ScrollView>
        {run && <Label size={13} tone="muted">{run.total - run.counts.pending}/{run.total} 已处理
          {state.resultViews ? resultOptions.filter(item => item.status !== 'all' && item.count > 0)
            .map(item => ' · ' + item.label + ' ' + item.count).join('')
            : ` · ${run.counts.mismatch} 个建议屏蔽 · ${run.counts.review} 个待复核 · ${run.counts.failed + run.counts.interrupted} 个未完成`}</Label>}
        {run?.mode === 'disabled' && run.reason === 'no_targets' && <Label size={13} tone="muted">没有未启用的官方 ChatGPT 订阅账号</Label>}
        {run && state.resultViews ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {resultOptions.filter(item => item.status === 'all' || item.status === filter || item.count > 0).map(item =>
            <Chip key={item.status} label={item.label} selected={filter === item.status} disabled={busy} testID={'fingerprint-filter-' + item.status}
              onPress={() => selectBatch(run.id, item.status)} />)}
        </View> : run?.mode !== 'disabled' && <Chip label={filter === 'mismatch' ? '显示全部' : '仅看建议屏蔽'}
          onPress={() => { setFilter(filter === 'mismatch' ? 'all' : 'mismatch'); setChecked(new Set()); }} />}
        {run && selectedReview.length > 0 && <Button label={`二次校验（${selectedReview.length}）`} variant="secondary"
          testID="fingerprint-rerun" disabled={disabled || !!active} onPress={() => act(async () => {
            const value = await request({ op: 'rerun', runId: run.id, rowIds: selectedReview.map(row => row.id) });
            if (!('stale' in value) || !value.runId) throw new Error('所选项目已过期或账号、模型已不可用。');
            if (value.stale.length) setNotice(`${value.stale.length} 项已过期或不可用。`);
            selectBatch(value.runId);
            await readState(value.runId);
          })} />}
        {candidates.length > 0 && state.manage && <>
          <Chip label="选择本页建议屏蔽项" disabled={disabled} onPress={() => setChecked(current => new Set([...current, ...candidates.map(row => row.id)]))} />
          {appliedCount > 0 && <Button testID="fingerprint-block" label={`屏蔽 ${appliedCount} 个账号的全部模型`} variant="danger"
            disabled={disabled || !!active} onPress={() => block(selectedBlocks)} />}
        </>}
      </Card>}
      {!state.history.length && !active && <Label tone="muted">暂无检测批次。</Label>}
      {!openedReport && inspectionReport}
      {rows.map(row => {
        const evidence = row.evidence?.at(-1);
        const selectable = state.manage && candidates.includes(row);
        const anomaly = lunaReason(row.reason);
        const lunaFingerprint = row.status === 'mismatch' && row.evidence?.length === 2 &&
          row.evidence.every(item => /^gpt-[\d.]+-luna$/.test(item.accepted ?? ''));
        const displayed = resultOptions.find(item => item.status === row.resultStatus)?.label;
        const result = displayed ?? (anomaly || lunaFingerprint ? 'Luna 降智' : run?.mode === 'disabled'
          ? ({ match: '已验证非 Luna', mismatch: '已验证非 Luna', unsupported: '无法复检' } as Partial<typeof label>)[row.status] ?? label[row.status]
          : label[row.status]);
        const recovery = row.recovery === 'restored' ? '已恢复' : row.recovery === 'restore_unconfirmed' ? '恢复未确认'
          : row.blocked ? '已屏蔽' : run?.mode === 'disabled' ? '复检时未启用' : '';
        const detail = describeReason(row.reason);
        return <Card key={row.id}>
          <Label weight="bold">{row.provider} · {accountLabels.get(row.accountId) ?? row.label}</Label>
          <Label size={13}>{row.model || '没有参考型号'} · {result}</Label>
          {evidence?.candidate && <Label size={13} tone="muted">指纹候选 {evidence.candidate} · 评分 {Math.round(evidence.score * 100)}%</Label>}
          {(detail || recovery) && <Label size={13} tone="muted">{[detail, recovery].filter(Boolean).join(' · ')}</Label>}
          {selectable && <View style={{ flexDirection: 'row', gap: 7, flexWrap: 'wrap' }}>
            <Chip label={checked.has(row.id) ? '已选' : '加入批量屏蔽'} selected={checked.has(row.id)} disabled={disabled} onPress={() => choose(row.id)} />
            <Chip label="屏蔽整个账号" tone="danger" disabled={disabled || !!active} testID="fingerprint-block-account" onPress={() => block([row])} />
          </View>}
          {actionable.includes(row) && row.status === 'review' && <Chip label={checked.has(row.id) ? '已选二次校验' : '加入二次校验'}
            selected={checked.has(row.id)} disabled={disabled || !!active} onPress={() => choose(row.id)} />}
          {!full && canScan && row.expected && row.status !== 'pending' && !active && <Chip label="复测这一项" disabled={disabled}
            onPress={() => start({ op: 'start', provider: row.provider, model: row.model, accountId: row.accountId })} />}
        </Card>;
      })}
      {run && (state.resultViews ? nextRows !== null : rows.length >= 60 && rows.length < (filter === 'mismatch' ? run.counts.mismatch : run.total)) &&
        <Button variant="secondary" label="加载更多" disabled={disabled}
          onPress={() => act(() => readState(run.id, filter, nextRows ?? rows.at(-1)?.id))} />}
      {state.blocked.length > 0 && <Card>
        <Label weight="bold">已屏蔽账号</Label>
        {state.blocked.map(account => <Button key={account.accountId} variant="secondary" label={`恢复 ${account.label}`}
          disabled={disabled || !state.manage} onPress={() => act(async () => {
            const result = await request({ op: 'restore', accountIds: [account.accountId] });
            if ('results' in result) setNotice(result.results[0]?.status === 'restored' ? '账号已恢复。' : '未能确认账号恢复。');
            await readState(runId, filter);
          })} />)}
      </Card>}
    </>}
  </Sheet>;
}
