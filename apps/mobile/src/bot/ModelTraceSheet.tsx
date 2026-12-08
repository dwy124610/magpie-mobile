import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import type { ModelTraceReply, ModelTraceRequest, ModelTraceSummary, ModelTraceRun } from '@magpie-mobile/protocol';
import type { Companion } from '../companion';
import { Button, Card, Chip, Label, Sheet } from '../ui';
import { modelTracePushConfigured, setQuotaNotifications } from '../quotaNotifications';

type State = Extract<ModelTraceReply, { version: 1 }>;
type Preview = Extract<ModelTraceReply, { providers: string[] }>;
type Row = Extract<ModelTraceReply, { rows: unknown[] }>['rows'][number];
const label: Record<Row['status'], string> = {
  pending: '检测中', match: '与参考一致', mismatch: '建议屏蔽', review: '待复核',
  failed: '检测失败', unsupported: '未收录', cancelled: '已停止', interrupted: '已中断',
};
const reason: Record<string, string> = {
  timeout: '请求超时', rate_limited: '供应商限流', invalid_sample: '有效数字样本不足',
  route_unverified: '未确认命中目标', repeat_unconfirmed: '复测未确认差异', not_in_bank: '参考库未覆盖',
  below_absolute_probability_floor: '相似度不足', gateway_unavailable: '网关暂不可用',
};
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
  const [state, setState] = useState<State>();
  const [preview, setPreview] = useState<Preview>();
  const [provider, setProvider] = useState<string>();
  const [model, setModel] = useState<string>();
  const [pickModel, setPickModel] = useState(false);
  const [runId, setRunId] = useState(initialRun);
  const [run, setRun] = useState<ModelTraceRun>();
  const [rows, setRows] = useState<Row[]>([]);
  const [mismatchOnly, setMismatchOnly] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [push, setPush] = useState<{ available: boolean; enabled: boolean }>();
  const request = useCallback(async (input: ModelTraceRequest) => {
    const result = (await companion.run('modelTrace.request', input)).modelTrace;
    if (!result) throw new Error('请在已配对的电脑安装并运行模型指纹插件。');
    return result;
  }, [companion]);
  const actionLock = useRef(false);
  const readEpoch = useRef(0);

  const readState = useCallback(async (chosen?: string, only = false, after?: number) => {
    const generation = ++readEpoch.current;
    const value = await request({ op: 'state' });
    if (!('version' in value) || generation !== readEpoch.current) return;
    setState(value);
    const selected = chosen ?? value.active ?? value.history[0]?.id;
    if (!selected) return;
    const result = await request({ op: 'details', runId: selected, after, status: only ? 'mismatch' : undefined });
    if (!('rows' in result) || generation !== readEpoch.current) return;
    setRun(result.run ?? undefined);
    setRows(previous => after ? [...previous, ...result.rows.filter(row => !previous.some(other => other.id === row.id))] : result.rows);
  }, [request]);

  const blockedKey = state?.blocked.map(account => account.accountId).join(',') ?? '';
  useEffect(() => {
    let keep = true;
    setPreview(undefined);
    void request({ op: 'preview', provider, model }).then(value => { if (keep && 'providers' in value) setPreview(value); })
      .catch(error => { if (keep) setProblem(error.message); });
    return () => { keep = false; };
  }, [blockedKey, model, provider, request]);
  useEffect(() => {
    const poll = () => { if (!actionLock.current) void readState(runId, mismatchOnly).catch(error => setProblem(error.message)); };
    poll();
    const timer = setInterval(poll, state?.active ? 4_000 : 30_000);
    return () => clearInterval(timer);
  }, [runId, mismatchOnly, readState, state?.active]);
  useEffect(() => {
    let keep = true;
    if (modelTracePushConfigured) void companion.run('modelTrace.pushStatus', {}).then(value => {
      if (keep) setPush(value.modelTracePush);
    }).catch(() => {});
    return () => { keep = false; };
  }, [companion]);

  function act(action: () => Promise<void>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setProblem('');
    void action().catch(error => setProblem(error.message)).finally(() => { actionLock.current = false; setBusy(false); });
  }
  function start(selection: { provider?: string; model?: string; accountId?: string }) {
    act(async () => {
      const next = await request({ op: 'start', ...selection });
      if ('runId' in next) {
        setRunId(next.runId); setMismatchOnly(false); setChecked(new Set());
        await readState(next.runId);
      }
    });
  }
  function choose(id: number) {
    setChecked(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function block(rowIds: number[]) {
    if (!run) return;
    act(async () => {
      const result = await request({ op: 'apply', runId: run.id, rowIds });
      setChecked(new Set());
      if ('results' in result) setProblem(`已确认屏蔽 ${result.results.filter(item => item.status === 'blocked').length} 个账号，${result.results.filter(item => ['failed', 'stale'].includes(item.status)).length} 项需核查。`);
      await readState(run.id, mismatchOnly);
    });
  }
  const candidates = rows.filter(row => row.status === 'mismatch' && !row.blocked);
  const appliedCount = new Set(candidates.filter(row => checked.has(row.id)).map(row => row.accountId)).size;
  const latest = state?.history.find(item => item.origin === 'scheduled' && item.status !== 'running');
  const hasProblems = latest && (latest.counts.mismatch || latest.counts.failed || latest.counts.interrupted || latest.status === 'failed');
  return <Sheet title="模型指纹" onClose={onClose}>
    {problem ? <View accessibilityLiveRegion="polite"><Label tone="warning">{problem}</Label></View> : null}
    {!state ? <Label tone="muted">请确认电脑上的模型指纹插件正在运行。</Label> : <>
      {hasProblems ? <Card>
        <Label weight="bold">巡检有待处理结果</Label>
        <Label size={13} tone="warning">{at(latest.finishedAt ?? latest.startedAt)} · {latest.counts.mismatch} 个组合建议屏蔽 · {latest.counts.failed + latest.counts.interrupted} 个检测未完成</Label>
        <Button testID="fingerprint-review-alert" variant="secondary" label="查看巡检" onPress={() => {
          setRunId(latest.id); setMismatchOnly(Boolean(latest.counts.mismatch)); setChecked(new Set());
        }} />
      </Card> : null}
      <Card>
        <Label weight="bold">批量检测</Label>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          <Chip label="全部供应商" selected={!provider} onPress={() => { setProvider(undefined); setModel(undefined); }} />
          {provider ? <Chip label={provider} selected onPress={() => { setProvider(undefined); setModel(undefined); }} /> :
            preview?.providers.map(item => <Chip key={item} label={item} onPress={() => { setProvider(item); setModel(undefined); }} />)}
        </ScrollView>
        <Chip label={model ?? '选择模型'} onPress={() => setPickModel(value => !value)} />
        {pickModel && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          <Chip label="全部型号" selected={!model} onPress={() => { setModel(undefined); setPickModel(false); }} />
          {preview?.models.map(item => <Chip key={item} label={item} onPress={() => { setModel(item); setPickModel(false); }} />)}
        </ScrollView>}
        {preview && <Label tone="muted" size={13}>{preview.accounts} 个账号 · {preview.supported}/{preview.total} 个组合在库 · 首测 {preview.supported * 3} 条请求</Label>}
        <Button testID="fingerprint-start" label={state.active ? '查看当前检测' : '开始检测'} disabled={busy || (!state.active && !preview?.supported)}
          onPress={() => state.active ? (setRunId(state.active), setMismatchOnly(false)) : start({ provider, model })} />
        {state.active && <Button variant="secondary" label="停止检测" disabled={busy} onPress={() => act(async () => {
          await request({ op: 'cancel', runId: state.active! }); await readState(runId);
        })} />}
      </Card>
      <Card>
        <Label weight="bold">官方 ChatGPT 巡检</Label>
        <Label tone="muted" size={13}>每天 08:00、12:00、18:00（北京时间）</Label>
        <Button variant="secondary" testID="fingerprint-schedule" label={state.scheduled ? '暂停定时巡检' : '启用定时巡检'}
          disabled={busy} onPress={() => act(async () => { await request({ op: 'schedule', enabled: !state.scheduled }); await readState(runId, mismatchOnly); })} />
        {push?.available ? <Button variant="secondary" label={push.enabled ? '关闭手机巡检推送' : '开启手机巡检推送'}
          disabled={busy} testID="fingerprint-push"
          onPress={() => act(async () => { await setQuotaNotifications(companion, !push.enabled, 'modeltrace');
            setPush((await companion.run('modelTrace.pushStatus', {})).modelTracePush); })} /> :
          <Label size={13} tone="muted">手机后台推送需要桌面与中继配置。</Label>}
      </Card>
      {state.history.length > 0 && <Card>
        <Label weight="bold">最近批次</Label>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {state.history.map(item => <Chip key={item.id} label={`${at(item.startedAt).slice(5)} ${item.origin === 'scheduled' ? '巡检' : '手动'}`}
            selected={item.id === run?.id} onPress={() => { setRunId(item.id); setMismatchOnly(false); setChecked(new Set()); }} />)}
        </ScrollView>
        {run && <Label size={13} tone="muted">{run.total - run.counts.pending}/{run.total} 已处理 · {run.counts.mismatch} 个建议屏蔽 · {run.counts.review} 个待复核 · {run.counts.failed + run.counts.interrupted} 个未完成</Label>}
        <Chip label={mismatchOnly ? '显示全部' : '仅看建议屏蔽'} onPress={() => { setMismatchOnly(!mismatchOnly); setChecked(new Set()); }} />
        {candidates.length > 0 && state.manage && <>
          <Chip label="选择本页建议屏蔽项" onPress={() => setChecked(new Set(candidates.map(row => row.id)))} />
          {appliedCount > 0 && <Button testID="fingerprint-block" label={`屏蔽 ${appliedCount} 个账号的全部模型`} variant="danger"
            disabled={busy || !run} onPress={() => block(candidates.filter(row => checked.has(row.id)).map(row => row.id))} />}
        </>}
      </Card>}
      {rows.map(row => {
        const evidence = row.evidence?.at(-1);
        const selectable = state.manage && row.status === 'mismatch' && !row.blocked;
        return <Card key={row.id}>
          <Label weight="bold">{row.provider} · {row.label}</Label>
          <Label size={13}>{row.model || '没有参考型号'} · {row.blocked ? '已屏蔽' : label[row.status]}</Label>
          {evidence?.candidate && <Label size={13} tone="muted">指纹候选 {evidence.candidate} · 评分 {Math.round(evidence.score * 100)}%</Label>}
          {row.reason && reason[row.reason] && <Label size={13} tone="muted">{reason[row.reason]}</Label>}
          {selectable && <View style={{ flexDirection: 'row', gap: 7, flexWrap: 'wrap' }}>
            <Chip label={checked.has(row.id) ? '已选' : '加入批量屏蔽'} selected={checked.has(row.id)} onPress={() => choose(row.id)} />
            <Chip label="屏蔽整个账号" tone="danger" disabled={busy} testID="fingerprint-block-account" onPress={() => block([row.id])} />
          </View>}
          {row.expected && row.status !== 'pending' && !state.active && <Chip label="复测这一项"
            onPress={() => start({ provider: row.provider, model: row.model, accountId: row.accountId })} />}
        </Card>;
      })}
      {run && rows.length >= 60 && rows.length < (mismatchOnly ? run.counts.mismatch : run.total) &&
        <Button variant="secondary" label="加载更多" disabled={busy} onPress={() => act(() => readState(run.id, mismatchOnly, rows.at(-1)?.id))} />}
      {state.blocked.length > 0 && <Card>
        <Label weight="bold">已屏蔽账号</Label>
        {state.blocked.map(account => <Button key={account.accountId} variant="secondary" label={`恢复 ${account.label}`}
          disabled={busy || !state.manage} onPress={() => act(async () => {
            const result = await request({ op: 'restore', accountIds: [account.accountId] });
            if ('results' in result) setProblem(result.results[0]?.status === 'restored' ? '账号已恢复。' : '未能确认账号恢复。');
            await readState(runId, mismatchOnly);
          })} />)}
      </Card>}
    </>}
  </Sheet>;
}
