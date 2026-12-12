import { memo, useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, ScrollView, View } from 'react-native';
import { Button, Chip, Label, usePalette } from '../ui';
import { Group, Line, styles } from './InspectionControls';
import { labels, resultKind, runLabels } from './inspection';
import type { Row } from './inspection';
import type { useInspection } from './useInspection';

export type Center = ReturnType<typeof useInspection>;
const changes = { restored: '已恢复', newLuna: '新增 Luna', continuing: '持续 Luna', modelRestored: '部分恢复', incomparable: '无法对比' };
const comparison = { unfinished: '本轮未完成', no_targets: '没有可检测账号', no_baseline: '暂无历史基准', bank_changed: '指纹库已变化',
  new_scope: '本轮新增', removed_scope: '本轮未覆盖', model_changed: '参考模型变化', inconclusive: '待确认', compared: '已对比' };
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
export function at(time: number) {
  const value = date.format(time);
  return (value.slice(0,10) === date.format(Date.now()).slice(0,10) ? '今天' : value.slice(5,10)) + ' ' + value.slice(-5);
}
export function confirmStop(label: string) {
  return new Promise<boolean>(resolve => {
    Alert.alert('停用账号', `${label}\n停用后，该账号的所有模型将暂停参与正常路由。`, [
      { text: '取消', style: 'cancel', onPress: () => resolve(false) },
      { text: '确认停用', style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}
const reason: Record<string, string> = {
  timeout: '请求超时', rate_limited: '供应商限流', invalid_sample: '有效数字样本不足',
  route_unverified: '未确认命中目标', repeat_unconfirmed: '复测未确认差异', not_in_bank: '参考库未覆盖',
  below_absolute_probability_floor: '相似度不足', gateway_unavailable: '网关暂不可用',
  host_restarted: 'Magpie 已重启', cancelled: '手动停止',
};
const lunaReason = (value: string | null) => value === 'luna_timeout' ? '请求达到 120 秒'
  : value === 'luna_request_error' ? '模型请求报错' : value?.startsWith('luna_http_') ? 'HTTP ' + value.slice(10) : '';
const describeReason = (value: string | null) => lunaReason(value) || (value ? reason[value] : undefined);
const tone = (value: string) => value === 'luna' || value === 'mismatch' || value === 'failed' ? 'danger'
  : value === 'review' ? 'warning' : value === 'restored' ? 'success' : 'muted';
function action(row: Row, manage: boolean, blocked: Set<string>) {
  if (manage && blocked.has(row.accountId)) return 'restore';
  if (row.provider !== 'codex' || !row.expected) return;
  if (row.status === 'review') return 'rerun';
  if (manage && row.status === 'mismatch' && !row.blocked) return 'apply';
}
const ResultRow = memo(function ResultRow({ row, disabledRun, checked, inspect, toggle, blocked }: {
  row: Row; disabledRun: boolean; checked?: boolean; inspect(id: number): void; toggle(id: number): void; blocked: boolean;
}) {
  const p = usePalette();
  const status = resultKind(row, disabledRun);
  return <View style={{ flexDirection: 'row', backgroundColor: p.surface }}>
    {checked !== undefined && <Pressable testID={'select-' + row.id} accessibilityRole="checkbox" accessibilityState={{ checked }}
      accessibilityLabel={'选择 ' + row.label + ' ' + row.model} onPress={() => toggle(row.id)}
      style={{ width: 44, alignItems: 'center', justifyContent: 'center' }}>
      <Label size={22} tone={checked ? 'primary' : 'muted'}>{checked ? '☑' : '○'}</Label>
    </Pressable>}
    <View style={{flex:1}}>
      <Line title={row.label} detail={row.model || '无参考型号'} value={labels[status] + (blocked ? ' · 已屏蔽' : '')}
        tone={tone(status)} testID={'result-' + row.id} onPress={() => inspect(row.id)} />
    </View>
  </View>;
});

export function ResultList({ c }: { c: Center }) {
  const { state, results, checked, check, selection, inspect, rows, active } = c;
  const run = results?.run;
  const report = c.report?.report;
  const p = usePalette();
  const blocked = useMemo(() => new Set(state?.blocked.map(item => item.accountId)), [state?.blocked]);
  const canAct = c.full && run && run.status !== 'running' && run.mode !== 'disabled';
  const kind = (row: Row) => canAct ? action(row, !!state?.manage, blocked) : undefined;
  const toggle = useCallback((id: number) => check(old => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id); else if (next.size < 500) next.add(id);
    return next;
  }), [check]);
  const selected = rows.filter(row => checked.has(row.id));
  const rerun = selected.filter(row => kind(row) === 'rerun');
  const apply = [...new Map(selected.filter(row => kind(row) === 'apply').map(row => [row.accountId,row])).values()];
  const restore = [...new Set(selected.filter(row => kind(row) === 'restore').map(row => row.accountId))];
  const disabled = c.disabled || !!active;
  const filters = state?.resultViews ? results?.resultOptions?.filter(item =>
    item.count || ['all','luna','review','failed','match'].includes(item.status)) : [
      {status:'all' as const,count:run?.total}, {status:'mismatch' as const,count:run?.counts.mismatch}];
  const detail = rows.find(row => row.id === c.detail);
  const change = c.report?.changes.find(v => v.accountId === detail?.accountId && v.model === detail?.model);
  const header = <View style={{ gap: 12, marginBottom: 12 }}>
    {run && <Group>
      <Line title={run.origin === 'scheduled' ? '定时巡检报告' : run.mode === 'disabled' ? '未启用复检' : '手动检测'}
        detail={at(run.startedAt) + ' · 已完成 ' + (run.total - run.counts.pending) + ' / ' + run.total + ' 项'}
        value={runLabels[run.status]} />
      {run.reason === 'no_targets' && <Line title="没有符合条件的账号" />}
      {run.origin === 'scheduled' && run.status !== 'running' && state?.resultViews &&
        <Line title="历史变化" value={report ? '恢复 ' + report.counts.restored + ' · 新增 Luna ' + report.counts.newLuna : undefined}
          detail={report?.baseline ? '对比 ' + at(report.baseline.startedAt) : report ? comparison[report.comparison] : '暂无可用报告'}
          onPress={() => c.go('历史变化')} />}
    </Group>}
    {active === selection.id && !state?.readOnly && <Chip label="停止检测" tone="danger" testID="fingerprint-cancel"
      disabled={c.disabled} onPress={() => c.act(async send => { await send({ op:'cancel', runId:selection.id }); })} />}
    {filters && <View style={styles.wrap}>{filters.map(item => <Chip key={item.status} selected={item.status === selection.filter}
      testID={'fingerprint-filter-' + item.status} label={labels[item.status] + ' ' + (item.count ?? '')}
      disabled={!c.connected} onPress={() => { if (selection.filter !== item.status) c.open(selection.id, item.status); }} />)}</View>}
    {canAct && rows.some(row => kind(row)) && <View style={styles.spread}>
      <Chip label="选择可操作项" onPress={() => check(new Set(rows.filter(row => kind(row)).slice(0,500).map(row => row.id)))} />
      {!!checked.size && <Chip label={'取消选择 · ' + checked.size} onPress={() => check(new Set())} />}
    </View>}
  </View>;
  const list = <FlatList key={selection.id + selection.filter} data={rows} keyExtractor={row => String(row.id)}
    style={{ flex: 1 }} contentContainerStyle={{ padding: 14, paddingBottom: 36 }} windowSize={7} initialNumToRender={10}
    onViewableItemsChanged={c.trackVisible} ListHeaderComponent={header} renderItem={({item}) => <ResultRow row={item} inspect={inspect} toggle={toggle}
      blocked={blocked.has(item.accountId)} disabledRun={run?.mode === 'disabled'} checked={kind(item) ? checked.has(item.id) : undefined} />}
    ListEmptyComponent={<Label tone="muted">{run ? '没有符合条件的结果' : c.issue ? '' : '正在加载结果…'}</Label>}
    onEndReachedThreshold={0.5} onEndReached={() => { if (!detail && results?.nextAfter) void c.more(); }}
    ListFooterComponent={results?.nextAfter ? <Button label="加载更多" disabled={!c.connected || c.paging} variant="ghost" onPress={() => void c.more()} /> : undefined} />;
  return <>
    <View style={{ flex: 1, display: detail ? 'none' : 'flex' }}>{list}</View>
    {detail ? <ScrollView contentContainerStyle={styles.content}>
      <Group title="检测结论">
        <Line title={detail.label} detail={detail.model} value={labels[resultKind(detail,run?.mode === 'disabled')]} tone={tone(resultKind(detail))} />
        <Line title="参考模型" value={detail.expected ?? '未收录'} />
        <Line title="原因" detail={describeReason(detail.reason) || detail.reason || (resultKind(detail) === 'luna' ? '两轮指纹命中 Luna' :
          detail.status === 'mismatch' ? '与参考指纹不一致' : '无额外说明')} />
        {(detail.recovery || detail.blocked) && <Line title="处置" value={detail.recovery === 'restored' ? '已恢复' :
          detail.recovery === 'restore_unconfirmed' ? '恢复未确认' : '已屏蔽'} />}
      </Group>
      <Group title="指纹评分">
        {detail.evidence?.length ? detail.evidence.map((v,i) => <Line key={i} title={v.accepted ?? v.candidate ?? '无匹配'}
          detail={['第 ' + (i+1) + ' 轮', describeReason(v.reason) || v.reason].filter(Boolean).join(' · ')}
          value={(v.score * 100).toFixed(1) + '%'} />) : <Line title="暂无有效样本" />}
      </Group>
      <Group title="历史变化">
        {change ? <Line title={changes[change.kind]} detail={(change.from ? labels[change.from.status] : '未覆盖') + ' → ' +
          (change.to ? labels[change.to.status] : '未覆盖')} /> : <Line title={report ? '本页没有该组合的变化记录' : '仅定时巡检提供历史对比'} />}
        {report && <Line title="查看本轮变化" onPress={() => { inspect(undefined); c.go('历史变化'); }} />}
        {!c.full && !state?.readOnly && detail.expected && !active && detail.status !== 'pending' && <Line title="复测这一项"
          disabled={c.disabled} onPress={() => c.act(async send => {
            const v = await send({op:'start', provider:detail.provider, accountId:detail.accountId, model:detail.model});
            if ('runId' in v && v.runId) c.open(v.runId);
          })} />}
      </Group>
    </ScrollView> : !!checked.size && <View style={[styles.bar, styles.wrap, { borderColor: p.border }]}>
      {!!rerun.length && <Button label={'二次校验 ' + rerun.length} testID="fingerprint-rerun" disabled={disabled}
        onPress={() => c.act(async send => {
          const v = await send({ op:'rerun', runId:selection.id, rowIds:rerun.map(row => row.id) });
          if (!('stale' in v) || !v.runId) throw new Error('所选项目已过期或不可用。');
          if (v.stale.length) c.notify(v.stale.length + ' 项已过期。');
          c.open(v.runId);
        })} />}
      {!!apply.length && <Button label={'屏蔽 ' + apply.length + ' 个账号'} variant="danger" testID="fingerprint-block" disabled={disabled}
        onPress={() => c.act(async send => {
          let stopped = 0, failed = 0;
          for (const row of apply) {
            if (!await confirmStop(row.label)) break;
            const v = await send({ op:'apply', runId:selection.id, rowIds:[row.id], confirmed:true });
            if ('results' in v && v.results[0]?.status === 'blocked') stopped++; else failed++;
          }
          check(new Set()); c.notify(`已屏蔽 ${stopped} 个账号，${failed} 项需核查。`);
        })} />}
      {!!restore.length && <Button label={'恢复 ' + restore.length + ' 个账号'} disabled={disabled}
        onPress={() => restoreAccounts(c, restore, () => check(new Set()))} />}
    </View>}
  </>;
}
function restoreAccounts(c: Center, ids: string[], done: () => void) {
  c.act(async send => {
    let restored = 0;
    for (let i = 0; i < ids.length; i += 100) {
      const v = await send({ op:'restore', accountIds:ids.slice(i,i+100) });
      if ('results' in v) restored += v.results.filter(item => item.status === 'restored').length;
    }
    done(); c.notify(`已恢复 ${restored} 个账号，${ids.length - restored} 项需核查。`);
  });
}

export function BlockedList({ c }: { c: Center }) {
  const [ids, setIds] = useState<string[]>([]);
  const accounts = c.state?.blocked ?? [];
  const valid = accounts.filter(item => ids.includes(item.accountId)).map(item => item.accountId);
  return <>
    <FlatList data={accounts} contentContainerStyle={{padding:16}} keyExtractor={item => item.accountId}
      ListEmptyComponent={<Label>暂无已屏蔽账号</Label>} renderItem={({item}) =>
        <Line title={c.names.get(item.accountId) ?? item.label} detail={at(item.at)} checked={ids.includes(item.accountId)}
          onPress={() => setIds(ids.includes(item.accountId) ? ids.filter(v => v !== item.accountId) : [...ids,item.accountId])} />} />
    <View style={styles.inset}><Button label={'恢复 ' + valid.length + ' 个账号'} disabled={c.disabled || !c.state?.manage || !valid.length || !!c.active}
      onPress={() => restoreAccounts(c, valid, () => setIds([]))} /></View>
  </>;
}
export function Changes({ c }: { c: Center }) {
  const report = c.report?.report;
  return <FlatList data={c.report?.changes} contentContainerStyle={{ padding:16 }} keyExtractor={item => item.accountId + '/' + item.model}
    ListHeaderComponent={report ? <View style={styles.inset}>
      <Label weight="bold">{at(report.startedAt)} · {report.accounts} 个账号 · {report.total} 项</Label>
      <Label tone="muted">{report.baseline ? '对比 ' + at(report.baseline.startedAt) : comparison[report.comparison]}</Label>
      <Label>新增 Luna {report.counts.newLuna} · 持续 {report.counts.continuing} · 恢复 {report.counts.restored}</Label>
    </View> : undefined}
    renderItem={({item}) => <Line title={c.names.get(item.accountId) ?? item.label} detail={[item.model, (item.from ? labels[item.from.status] : '未覆盖') + ' → ' +
      (item.to ? labels[item.to.status] : '未覆盖'), item.reason && comparison[item.reason]].filter(Boolean).join(' · ')}
      value={changes[item.kind]} tone={item.kind === 'restored' ? 'success' : item.to?.status === 'luna' ? 'danger' : 'muted'} />}
    ListEmptyComponent={<Label tone="muted">{report ? '没有历史变化' : '暂无可用报告'}</Label>}
    ListFooterComponent={c.report?.nextAfter ? <Button label="加载更多变化" variant="ghost" disabled={c.paging || !c.connected}
      onPress={() => void c.more()} /> : undefined} />;
}
