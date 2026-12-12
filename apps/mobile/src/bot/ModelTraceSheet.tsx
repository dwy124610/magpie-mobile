import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from 'zustand';
import type { ModelTraceRequest, ModelTraceSummary } from '@magpie-mobile/protocol';
import type { Companion } from '../companion';
import { Icon } from '../icons';
import { useReduceMotion } from '../motion';
import { Button, Card, Chip, Field, Label, usePalette } from '../ui';
import { setQuotaNotifications } from '../quotaNotifications';
import { Group, Line, Picker, Schedule, styles } from './InspectionControls';
import { at, BlockedList, Changes, confirmStop, ResultList } from './InspectionResults';
import type { Center } from './InspectionResults';
import { runLabels } from './inspection';
import { useInspection } from './useInspection';

export function ModelTraceSummaryCard({ companion }: { companion: Companion }) {
  const [summary, setSummary] = useState<ModelTraceSummary>();
  const online = useStore(companion.store, s => s.status === 'online');
  useEffect(() => {
    if (!online) return;
    let gone = false;
    async function read() {
      const result = await companion.run('modelTrace.summary', {}).catch(() => null);
      if (!gone) setSummary(result?.modelTraceSummary);
    }
    void read();
    const timer = setInterval(() => void read(), 60_000);
    return () => { gone = true; clearInterval(timer); };
  }, [companion, online]);
  if (!summary?.available) return null;
  return <Card>
    <Label weight="bold">模型巡检</Label>
    <Label tone="muted">{summary.at === null ? '暂无巡检记录' : at(summary.at) + ' · ' + summary.total + ' 个组合'}</Label>
    {summary.at !== null && <Label tone={summary.anomalies ? 'warning' : 'muted'}>异常组合 {summary.anomalies}</Label>}
  </Card>;
}

function History({ c, all = false }: { c: Center; all?: boolean }) {
  const history = c.state?.history ?? [];
  return <Group title="检测记录" action={!all && <Pressable accessibilityRole="button" hitSlop={10} testID="inspection-history"
    onPress={() => c.go('检测记录')}><Label tone="primary">查看全部 ›</Label></Pressable>}>
    {!history.length && <Line title="暂无检测记录" />}
    {history.slice(0, all ? history.length : 2).map(run => <Line key={run.id} testID={'history-' + run.id}
      title={run.mode === 'disabled' ? '未启用复检' : run.origin === 'scheduled' ? '定时巡检' : '手动检测'}
      detail={at(run.startedAt) + ' · ' + run.total + ' 项'} value={runLabels[run.status]}
      tone={run.status === 'failed' ? 'danger' : run.status === 'running' ? 'primary' : 'muted'} onPress={() => c.open(run.id)} />)}
  </Group>;
}

function Home({ c }: { c: Center }) {
  const p = usePalette();
  const { scheduled: last, state, active } = c;
  const progress = state?.progress;
  const percent = progress?.total ? Math.min(100, Math.floor(100 * progress.completed / progress.total)) : 0;
  const report = c.report?.report;
  const count = (status: string) => report?.results.find(v => v.status === status)?.count;
  const luna = c.report && !c.report.nextAfter ? new Set(c.report.changes.filter(v => v.to?.status === 'luna').map(v => v.accountId)).size : undefined;
  return <>
    <ScrollView contentContainerStyle={styles.content} testID="inspection-home">
      {active && <Group>
        <Pressable accessibilityRole="button" testID="inspection-progress" onPress={() => c.open(active)}
          style={({pressed}) => [styles.inset, { backgroundColor: pressed ? p.soft : p.surface }]}>
          <View style={styles.spread}><Label size={18} weight="bold">正在检测</Label>
            <Label size={18} weight="bold" tone="primary">{percent}%</Label></View>
          <View style={{height:7, borderRadius:4, backgroundColor:p.track}}>
            <View style={{height:7, borderRadius:4, width:`${percent}%`, backgroundColor:p.primary}} />
          </View>
          <View style={styles.spread}><Label tone="muted">{progress ? `已完成 ${progress.completed} / ${progress.total} 项` : '正在准备检测范围'}</Label>
            <Label tone="primary">查看详情 ›</Label></View>
        </Pressable>
      </Group>}
      <Group title="最近一次定时巡检">
        {last ? <>
          <Line icon="calendar" title={at(last.startedAt)} detail={report ? report.accounts + ' 个账号 · ' + report.total + ' 项' : last.total + ' 项'}
            value={runLabels[last.status]} onPress={() => c.open(last.id)} testID="inspection-latest" />
          {state?.resultViews && <Line title="Luna 异常" tone="danger" icon="alert" testID="inspection-luna"
            value={luna !== undefined && luna === count('luna') ? luna + ' 个账号' : report ? count('luna') + ' 项' : '查看'}
            onPress={() => c.open(last.id, 'luna')} />}
          {!!(count('mismatch') ?? (!state?.resultViews && last.counts.mismatch)) &&
            <Line title="建议屏蔽" tone="danger" value={(count('mismatch') ?? last.counts.mismatch) + ' 项'}
              onPress={() => c.open(last.id, 'mismatch')} />}
          <Line title="待复核" icon="clock" tone="warning" value={(count('review') ?? last.counts.review) + ' 项'}
            onPress={() => c.open(last.id, state?.resultViews ? 'review' : 'all')} />
          <Line title="检测失败" icon="wifi-off" tone="danger" value={(count('failed') ?? last.counts.failed) + ' 项'}
            onPress={() => c.open(last.id, state?.resultViews ? 'failed' : 'all')} />
          {report && <Line title="已恢复" icon="check-circle" tone="success" value={report.counts.restored + ' 个账号'}
            testID="inspection-restored" onPress={() => c.open(last.id, 'all', true)} />}
        </> : <Line title={state ? '暂无定时巡检记录' : '正在同步巡检状态…'} />}
      </Group>
      {!!state?.blocked.length && <Group><Line title="已屏蔽账号" value={state.blocked.length + ' 个'} onPress={() => c.go('已屏蔽账号')} /></Group>}
      <History c={c} />
      {state?.readOnly && <Label tone="muted">当前可查看巡检报告。请在 Mac 的模型指纹插件开启手机操作桥接后发起检测。</Label>}
    </ScrollView>
    {(!state?.readOnly || active) && <View style={[styles.bar, { borderColor: p.border }]}>
      <Button testID="fingerprint-start" label={active ? '查看当前检测' : '发起检测'} disabled={!state || !active && c.disabled}
        onPress={() => active ? c.open(active) : c.go('发起检测')} />
    </View>}
  </>;
}

function Range({ c }: { c: Center }) {
  const { catalog, preview, scope } = c;
  return <Group title="检测范围">
    {c.state?.accountPicker && <Line title="账号" icon="users" testID="fingerprint-account-picker"
      value={(scope?.accountIds?.length ?? catalog?.accountOptions?.length ?? '—') + ' 个'} disabled={!catalog?.accountOptions || c.busy}
      onPress={() => c.pick('账号')} />}
    <Line title="模型" icon="cpu" testID="fingerprint-model-picker" disabled={!catalog || c.busy}
      value={scope?.models.length ? scope.models.length + ' 个' : '全部模型'} detail={scope?.models.slice(0,2).join('、')}
      onPress={() => c.pick('模型')} />
    <View style={styles.inset}>{preview ? <>
      <Label weight="medium">{preview.accounts} 个账号 · {preview.models.length} 个模型 · {preview.total} 个组合</Label>
      <Label tone="muted">有参考指纹 {preview.supported} 项，预计首测 {preview.supported * 3} 次请求</Label>
    </> : <Label tone="muted">正在计算检测范围…</Label>}</View>
  </Group>;
}

function Setup({ c, companion }: { c: Center; companion: Companion }) {
  const { state, schedule, disabled, active, full, limit, savedLimit, push } = c;
  const settings = c.page === '巡检设置';
  function start(input: Extract<ModelTraceRequest, { op:'start' }>) {
    c.act(async send => {
      const v = await send(input);
      if (!('runId' in v) || !v.runId) throw new Error('未收到批次编号，请刷新后确认。');
      c.open(v.runId);
    });
  }
  if (!settings) return <>
    <ScrollView contentContainerStyle={styles.content}>
      <Range c={c} />
      {state?.disabledRecheck && <Group title="未启用账号">
        <Line title="复检未启用账号" detail="复检所有未启用的官方 ChatGPT 订阅，自动隔离的账号验证通过后可恢复。"
          testID="fingerprint-recheck-disabled" disabled={disabled || !!active} onPress={() => start({op:'start',mode:'disabled'})} />
      </Group>}
    </ScrollView>
    <View style={styles.inset}><Button label={c.busy ? '正在发起…' : '开始检测'} testID="inspection-submit"
      disabled={disabled || !!active || !c.preview?.supported || c.manual.accountIds?.length === 0}
      onPress={() => start({op:'start', accountIds:state?.accountPicker ? c.manual.accountIds : undefined,
        ...(full ? { models:c.manual.models } : { model:c.manual.models[0] })})} /></View>
  </>;
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    {full ? <>
      <Group title="定时巡检 · 北京时间">
        {schedule ? <Schedule cron={schedule.cron} change={cron => c.setSchedule({...schedule,cron})} /> : <Line title="正在读取设置…" />}
      </Group>
      <Range c={c} />
      <Button label="保存巡检设置" disabled={disabled || !schedule || !c.preview || JSON.stringify(c.saved) === JSON.stringify(schedule)}
        testID="fingerprint-schedule" onPress={() => c.act(async send => {
          const v = await send({op:'inspection', ...schedule!});
          if (!('cron' in v)) throw new Error('未确认巡检设置。');
          c.setSchedule(v); c.notify('巡检设置已保存。');
        })} />
      <Group title="并发上限"><View style={styles.inset}>
        <Field label="并发账号数（1–6）" placeholder="默认 6" keyboardType="number-pad" testID="fingerprint-limit"
          value={limit ?? ''} onChangeText={c.setLimit} />
        <Button label="保存并发设置" variant="secondary" disabled={disabled || savedLimit === undefined ||
          !/^[1-6]?$/.test(limit ?? '') || limit === (savedLimit?.toString() ?? '')} onPress={() => c.act(async send => {
            const v = await send({op:'concurrency',limit:limit ? Number(limit) : null});
            if (!('limit' in v)) throw new Error('未确认并发设置。');
            c.setLimit(v.limit?.toString() ?? ''); c.notify('并发设置已保存。');
          })} />
      </View></Group>
      <Group title="Luna 异常复核">
        <View style={[styles.inset,styles.spread]}>
          <Label>启用异常复核</Label>
          <Switch value={!!state?.guardEnabled} disabled={disabled || !state?.manage && !state?.guardEnabled}
            onValueChange={enabled => c.act(async send => { await send({op:'guardConfig',enabled}); })} />
        </View>
        {!state?.manage && <Line title="请在 Mac 配置本机管理网关键" />}
        {state?.guardHistory?.filter(v => v.stage === 'pending_off' && state.guardEnabled).map(v =>
          <Line key={v.id} title={v.label} detail={v.detail} value="停用账号" tone="danger" disabled={disabled || !state.manage || !!active}
            onPress={() => c.act(async send => {
              if (!await confirmStop(v.label)) return;
              const result = await send({op:'guardStop',caseId:v.id,confirmed:true});
              c.notify('stopped' in result && result.stopped ? '账号已停用。' : '停用未确认，请核对 Mac。');
            })} />)}
        {state?.guardHistory?.slice(-3).reverse().map(v => <Line key={'log'+v.id} title={v.label} detail={v.detail} />)}
      </Group>
    </> : <Group title="定时巡检"><Line title="巡检时间请在 Mac 设置" value={state?.scheduled ? '暂停' : '启用'}
      disabled={disabled} onPress={() => c.act(async send => { await send({op:'schedule',enabled:!state?.scheduled}); })} /></Group>}
    <Group title="手机通知">
      {push?.available ? <Line title="巡检推送" value={push.enabled ? '关闭' : '开启'} disabled={disabled} testID="fingerprint-push"
        onPress={() => c.act(async () => { await setQuotaNotifications(companion, !push.enabled, 'modeltrace'); })} /> :
        <Line title="巡检推送尚未配置" detail="请检查手机构建、Mac 和中继的通知设置。" />}
    </Group>
    <Group title="连接诊断 · 仅本机">
      {companion.diagnostics().slice(-8).reverse().map((v,i) =>
        <Line key={i} title={{handshake:'握手',sync:'首次同步',close:'连接关闭',timeout:'请求超时',recovered:'恢复连接',network:'网络变化',legacy:'兼容旧桥接'}[v.event]}
          value={v.elapsedMs + ' ms'} detail={at(v.at) + (v.code ? ' · ' + v.code : '')} />)}
    </Group>
  </ScrollView>;
}

export function ModelTraceSheet({ companion, initialRun, onClose }: {
  companion: Companion; initialRun?: string; onClose(): void;
}) {
  const c = useInspection(companion,initialRun);
  const { page, picker, catalog, scope } = c;
  const p = usePalette();
  const reduced = useReduceMotion();
  const insets = useSafeAreaInsets();
  const error = useStore(companion.store, s => s.error);
  const home = page === '首页';
  const accounts = picker === '账号';
  const choices = useMemo(() => accounts ? catalog?.accountOptions ?? [] :
    [...new Set([...(c.full ? catalog?.modelOptions ?? [] : catalog?.models ?? []), ...(scope?.models ?? [])])]
      .map(id => ({id,label:id})), [accounts,catalog,c.full,scope?.models]);
  function back() {
    if (picker) c.pick(undefined);
    else if (c.detail) c.inspect(undefined);
    else if (home) onClose();
    else { c.go(page === '历史变化' && c.results ? '检测结果' : '首页'); c.check(new Set()); }
  }
  return <Modal presentationStyle="fullScreen" animationType={reduced ? 'none' : 'fade'} onRequestClose={back}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{flex:1, paddingTop:insets.top, paddingBottom:Math.max(insets.bottom,8), backgroundColor:p.bg}}>
      <View style={[styles.nav,{borderColor:p.border}]}>
        <Pressable testID="inspection-back" accessibilityRole="button" onPress={back} style={({pressed}) => [styles.navButton, {opacity: pressed ? 0.45 : 1}]}>
          <Icon name="chevron-left" color={p.primary} size={21} /><Label size={16} tone="primary">返回</Label>
        </Pressable>
        <Label weight="bold" size={17} style={{flex:1,textAlign:'center'}}>{picker ? '选择' + picker : c.detail ? '检测详情' : home ? '模型巡检' : page}</Label>
        {home ? <Pressable testID="inspection-settings" accessibilityRole="button" onPress={() => c.go('巡检设置')}
          style={({pressed}) => [styles.navButton,{justifyContent:'flex-end', opacity: pressed ? 0.45 : 1}]}>
          <Icon name="sliders" color={p.primary} size={18} /><Label size={16} tone="primary">设置</Label>
        </Pressable> : <View style={styles.navButton} />}
      </View>
      {(!c.connected || home) && <View style={[styles.spread,{paddingHorizontal:20,paddingTop:10}]}>
        <Label tone={c.connected ? 'success' : 'warning'}>{c.connected ? '●  Mac 在线' : '●  正在重连 · 只读'}</Label>
        <Label tone="muted" size={13}>{!c.connected ? error || '保留上次同步结果' :
          !c.stamp ? '同步中' : Date.now()-c.stamp < 60000 ? '刚刚更新' : at(c.stamp) + ' 更新'}</Label>
      </View>}
      {c.connected && (c.issue || c.notice) ? <View accessibilityLiveRegion="polite" style={[styles.spread,{padding:10}]}>
        <Label tone={c.issue ? 'warning' : 'success'} style={{flexShrink:1}}>{c.issue || c.notice}</Label>
        {c.issue ? <Chip label="重试" onPress={c.retry} /> : <Chip label="知道了" onPress={() => c.notify('')} />}
      </View> : null}
      {picker && scope ? <Picker items={choices} accounts={accounts} single={!accounts && !c.full} initial={accounts ? scope.accountIds ?? null : scope.models.length ? scope.models : null}
        confirm={value => {
          const patch = accounts ? {accountIds:value} : {models:value ?? []};
          const before = accounts ? scope.accountIds : scope.models;
          if (JSON.stringify(before ?? []) === JSON.stringify(value ?? [])) { c.pick(undefined); return; }
          c.setPreview(undefined);
          if (page === '巡检设置' && c.schedule) c.setSchedule({...c.schedule,...patch});
          else c.setManual({...c.manual,...patch});
          c.pick(undefined);
        }} /> : home ? <Home c={c} /> : page === '检测记录' ? <ScrollView contentContainerStyle={styles.content}><History c={c} all /></ScrollView>
        : page === '检测结果' ? <ResultList c={c} /> : page === '已屏蔽账号' ? <BlockedList c={c} /> :
          page === '历史变化' ? <Changes c={c} /> : <Setup c={c} companion={companion} />}
    </KeyboardAvoidingView>
  </Modal>;
}
