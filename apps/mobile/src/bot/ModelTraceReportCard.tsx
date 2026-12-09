import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { ModelTraceReply, ModelTraceReportPage, ModelTraceRequest, ModelTraceRun } from '@magpie-mobile/protocol';
import { Button, Card, Label } from '../ui';

const changes = { restored: '已恢复', newLuna: '新增 Luna 降智', continuing: '持续 Luna 降智',
  modelRestored: '部分模型恢复', incomparable: '无法对比' };
const comparison: Record<string, string> = { unfinished: '本轮未完成', no_targets: '本轮没有可检测的账号',
  no_baseline: '暂无可对比的历史巡检', bank_changed: '指纹库版本已变化', new_scope: '本轮新纳入',
  removed_scope: '本轮未覆盖', model_changed: '参考模型不可比', inconclusive: '检测结果待确认' };

export function ModelTraceReportCard({ run, request, format, reason, accounts }: {
  run: ModelTraceRun; request(input: ModelTraceRequest): Promise<ModelTraceReply>; format(time: number): string;
  reason(value: string | null): string | undefined; accounts: ReadonlyMap<string, string>;
}) {
  const [page, setPage] = useState<ModelTraceReportPage>();
  const [expanded, setExpanded] = useState(false);
  const [after, setAfter] = useState(0);
  const [retry, setRetry] = useState(0);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (run.status === 'running') return;
    let current = true;
    setLoading(true);
    setProblem('');
    void request({ op: 'inspectionReport', runId: run.id, after }).then(result => {
      if (!current || !('report' in result)) return;
      setPage(previous => after && previous ? { ...result, changes: [...previous.changes, ...result.changes] } : result);
    }).catch(error => {
      if (current) setProblem(error.message);
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [run.id, run.status, request, after, retry]);

  const report = page?.report;
  const labels = Object.fromEntries(report?.results.map(result => [result.status, result.label]) ?? []);
  const verdict = (value: ModelTraceReportPage['changes'][number]['to']) => value
    ? [labels[value.status] ?? value.status, reason(value.reason) || (value.status === 'luna' ? '两轮指纹命中 Luna' : '')]
      .filter(Boolean).join(' · ') : '未覆盖';
  return <Card>
    <Label weight="bold">巡检报告</Label>
    {report ? <>
      <Label size={13} tone="muted">{format(report.startedAt)} · {report.accounts} 个账号 · {report.total} 项检测</Label>
      {report.baseline && <Label size={13} tone="muted">对比 {format(report.baseline.startedAt)}</Label>}
      {report.comparison === 'compared' ? <Label size={13}>
        {(['restored', 'newLuna', 'continuing'] as const).map(kind => changes[kind] + ' ' + report.counts[kind] + ' 个').join(' · ')}
      </Label> : <Label size={13} tone="muted">{[comparison[report.comparison], report.status === 'completed' ? '' : reason(report.reason)].filter(Boolean).join(' · ')}</Label>}
      <Label size={13} tone="muted">本轮 Luna 降智 {report.results.find(item => item.status === 'luna')?.count ?? 0} 项</Label>
    </> : !problem && <Label size={13} tone="muted">{run.status === 'running' ? '巡检结束后生成报告。'
      : page ? '该巡检报告已过保留期或不存在。' : '正在读取巡检报告…'}</Label>}
    {!!page?.changes.length && <Button label={expanded ? '收起账号和模型变化' : '查看账号和模型变化'} variant="secondary"
      onPress={() => setExpanded(value => !value)} />}
    {expanded && page?.changes.map(item => <View key={item.accountId + '/' + item.model} style={{ gap: 3, paddingVertical: 4 }}>
      <Label size={13} weight="bold">{[changes[item.kind], accounts.get(item.accountId) ?? item.label, item.model].filter(Boolean).join(' · ')}</Label>
      <Label size={13} tone="muted">{[item.from && '上次 ' + verdict(item.from), '本次 ' + verdict(item.to),
        item.reason && comparison[item.reason]].filter(Boolean).join(' ｜ ')}</Label>
    </View>)}
    {expanded && page?.nextAfter && !problem ? <Button label="加载更多变化" variant="secondary" disabled={loading}
      onPress={() => setAfter(page.nextAfter!)} /> : null}
    {problem ? <>
      <Label size={13} tone="warning">{problem}</Label>
      <Button label="重新读取报告" variant="secondary" disabled={loading} onPress={() => setRetry(value => value + 1)} />
    </> : null}
  </Card>;
}
