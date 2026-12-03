import type { ActionParams, LiveRouteTraceItem } from '@magpie-mobile/protocol';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View, useColorScheme } from 'react-native';
import type { ScreenProps } from '../screenProps';
import { Button, Card, Chip, Field, Label, Section, Segmented, Sheet, usePalette } from '../ui';
import { RoutingGroupEditor } from './RoutingGroupEditor';
import type { RoutingGroup } from './RoutingGroupEditor';
import { ChoiceRow } from './ScreenModelPicker';
import { costLabel } from './cost';
import { compactCount, dateTimeLabel, durationLabel, shortProjectPath, useScreenAction } from './screenHelpers';

const TABS = ['实时请求', '路由状态'] as const;
const [LIVE, STATE] = TABS;
type RoutingProps = ScreenProps & { onLiveChange?: (active: boolean) => void };
type Trace = LiveRouteTraceItem;
type Attempt = Trace['attempts'][number];
type Tone = 'primary' | 'success' | 'warning' | 'danger';

export function Routing({ snapshot, traces, run, onLiveChange }: RoutingProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]>(LIVE);
  const [editing, setEditing] = useState<RoutingGroup>();
  useEffect(() => { onLiveChange?.(tab === LIVE); }, [onLiveChange, tab]);
  useEffect(() => () => onLiveChange?.(false), [onLiveChange]);

  if (editing && tab === STATE) return <RoutingGroupEditor key={editing.id} group={editing} snapshot={snapshot}
    run={run} onClose={() => setEditing(undefined)} />;
  return <View style={styles.screen}>
    <View style={styles.header}>
      <View accessible accessibilityRole="header"><Label size={22} weight="bold">实时路由</Label></View>
      <View testID="routing-mode">
        <Segmented values={TABS} selected={tab} onChange={value => setTab(value === STATE ? STATE : LIVE)} />
      </View>
    </View>
    {tab === LIVE ? <LiveRequests traces={traces} agents={snapshot.agents} />
      : <RouteState snapshot={snapshot} run={run} onEdit={setEditing} />}
  </View>;
}

function hasRetry(trace: Trace) { return trace.attempts.length > 1; }

function isAbnormal(trace: Trace) {
  return trace.status === 'error' || hasRetry(trace) || (trace.httpStatus ?? 0) >= 400
    || trace.attempts.some(attempt => typeof attempt.status === 'number' && attempt.status >= 400);
}

function statusBadge(trace: Trace): { label: string; tone: Tone } {
  const last = trace.attempts[trace.attempts.length - 1]?.status;
  const reported = trace.httpStatus ?? (typeof last === 'number' ? last : undefined);
  const code = reported !== undefined && reported >= 100 && reported <= 599 ? reported : undefined;
  const codeLabel = code === undefined ? '' : ` · ${code}`;
  if (trace.status === 'in_flight') {
    return { tone: 'primary', label: `生成中 ${durationLabel(trace.durationMs ?? Math.max(0, Date.now() - Date.parse(trace.startedAt)))}` };
  }
  if (trace.status === 'error' || (code ?? 0) >= 400) return { tone: 'danger', label: `请求异常${codeLabel}` };
  if (hasRetry(trace)) return { tone: 'warning', label: `Failover${codeLabel}` };
  return { tone: 'success', label: code === undefined ? '成功' : `${code} 成功` };
}

function traceMetrics(trace: Trace) {
  const { ttftMs, durationMs, inputTokens, outputTokens, costUsd, maskedCount } = trace;
  return [
    ttftMs === undefined ? '' : `TTFT ${durationLabel(ttftMs)}`,
    durationMs === undefined ? '' : durationLabel(durationMs),
    inputTokens !== undefined && outputTokens !== undefined ? `${compactCount(inputTokens + outputTokens)} tok`
      : inputTokens !== undefined ? `输入 ${compactCount(inputTokens)} tok` : outputTokens !== undefined ? `输出 ${compactCount(outputTokens)} tok` : '',
    costUsd === undefined ? '' : costLabel(costUsd),
    maskedCount ? `脱敏 ${maskedCount} 处` : '',
  ].filter(Boolean).join(' · ');
}

function attemptStatus(status: Attempt['status']) {
  if (status === 'in_flight') return '生成中';
  if (status === 429) return '429 限流';
  if (status >= 400) return `${status} 异常`;
  if (status >= 200 && status < 300) return `${status} 成功`;
  return String(status);
}

function attemptTone(status: Attempt['status']): Tone {
  if (status === 'in_flight') return 'primary';
  if (status === 429) return 'warning';
  return status >= 400 ? 'danger' : 'success';
}

function routedModel(provider?: string, model?: string) {
  return model?.startsWith(`${provider}/`) ? model : [provider, model].filter(Boolean).join('/');
}

function attemptTarget(attempt: Attempt) {
  return [routedModel(attempt.provider, attempt.model) || '模型未知', attempt.accountLabel].filter(Boolean).join(' · ');
}

function FastBadge({ tier }: { tier: Trace['serviceTier'] }) {
  return tier ? <Chip label={tier === 'priority' ? '⚡︎ Fast' : '⚡︎ Ultrafast'} tone="warning" /> : null;
}

function LiveRequests({ traces, agents }: Pick<ScreenProps, 'traces'> & { agents: ScreenProps['snapshot']['agents'] }) {
  const p = usePalette();
  const [agent, setAgent] = useState<{ id: string; name: string }>();
  const [onlyAbnormal, setOnlyAbnormal] = useState(false);
  const [opened, setOpened] = useState<Trace>();
  const agentNames = useMemo(() => {
    const names = new Map(agents.filter(entry => entry.installed).map(entry => [entry.id, entry.name]));
    for (const item of traces.items) if (!names.has(item.agentId)) names.set(item.agentId, item.agentName);
    if (agent && !names.has(agent.id)) names.set(agent.id, agent.name);
    return names;
  }, [agents, traces.items, agent]);
  const activeAgent = agent?.id;
  const visible = useMemo(() => traces.items.filter(trace => (!onlyAbnormal || isAbnormal(trace)) && (!activeAgent || trace.agentId === activeAgent))
    .sort((a, b) => Number(b.status === 'in_flight') - Number(a.status === 'in_flight') || Date.parse(b.startedAt) - Date.parse(a.startedAt)), [traces.items, onlyAbnormal, activeAgent]);
  const current = opened && traces.items.find(trace => trace.routeId === opened.routeId);
  // Keep an opened detail readable even when its item rolls out of the batch.
  useEffect(() => {
    if (current) setOpened(before => before?.routeId === current.routeId ? current : before);
  }, [current]);

  return <>
    <View style={styles.liveHeader}>
      <View testID="routing-inflight" accessibilityLiveRegion="polite" style={[styles.liveBanner, { backgroundColor: p.primarySoft }]}>
        <Label weight="medium" tone="primary" size={13}>⚡︎ {traces.inFlightCount} 笔请求生成中 · 实时监听</Label>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        <Chip label="全部" selected={!onlyAbnormal && !activeAgent} testID="routing-filter-all" onPress={() => { setOnlyAbnormal(false); setAgent(undefined); }} />
        <Chip label="仅异常/重试" selected={onlyAbnormal} testID="routing-filter-abnormal" onPress={() => setOnlyAbnormal(before => !before)} />
        {[...agentNames].map(([id, name]) => <Chip key={id} label={name || id} selected={activeAgent === id}
          testID={`routing-filter-agent-${id}`} onPress={() => setAgent(before => before?.id === id ? undefined : { id, name })} />)}
      </ScrollView>
    </View>
    <FlatList style={styles.screen} contentContainerStyle={styles.list} testID="routing-live-list" keyboardShouldPersistTaps="handled"
      data={visible} keyExtractor={trace => trace.routeId}
      ItemSeparatorComponent={TraceSeparator}
      ListEmptyComponent={<Card><Label tone="muted">{onlyAbnormal || activeAgent ? '暂无符合筛选条件的请求。' : '等待来自 Mac 的网关请求。'}</Label></Card>}
      renderItem={({ item }) => <TraceCard trace={item} onOpen={() => setOpened(item)} />} />
    {opened && <TraceDetail trace={current || opened} onClose={() => setOpened(undefined)} />}
  </>;
}

function TraceSeparator() { return <View style={styles.separator} />; }

function TraceCard({ trace, onOpen }: { trace: Trace; onOpen: () => void }) {
  const p = usePalette();
  const badge = statusBadge(trace);
  const folder = shortProjectPath(trace.folder);
  const title = [trace.agentName || trace.agentId, folder].filter(Boolean).join(' · ');
  const model = routedModel(trace.servedProvider, trace.servedModel) || trace.requestedModel || '模型未知';
  const metrics = traceMetrics(trace);
  const border = badge.tone === 'success' ? p.border : p[badge.tone];
  return <Pressable accessibilityRole="button" accessibilityLabel={`${badge.label}，${title}，${model}${metrics ? `，${metrics}` : ''}`}
    accessibilityHint="查看路由详情" testID={`routing-trace-${trace.routeId}`} onPress={onOpen}
    style={({ pressed }) => [styles.traceCard, {
      borderColor: border,
      backgroundColor: badge.tone === 'warning' ? p.warningSoft : p.surface,
      opacity: pressed ? 0.7 : 1,
    }]}>
    <View style={[styles.chips, styles.wrap]}>
      <Chip label={badge.label} tone={badge.tone} />
      <FastBadge tier={trace.serviceTier} />
    </View>
    <Label weight="bold">{title}</Label>
    <Label tone="muted" size={13}>→ {model}</Label>
    {isAbnormal(trace) && trace.attempts.length > 0 && <View style={styles.attempts}>
      {trace.attempts.slice(0, 3).map((attempt, index) => <Label key={index} size={12} tone={attemptTone(attempt.status)}>
        {index + 1}. {attemptTarget(attempt)} · {attemptStatus(attempt.status)}
      </Label>)}
      {trace.attempts.length > 3 && <Label tone="muted" size={12}>另有 {trace.attempts.length - 3} 次尝试 · 点击查看</Label>}
    </View>}
    {!!metrics && <Label tone="muted" size={12}>{metrics}</Label>}
  </Pressable>;
}

function TraceDetail({ trace, onClose }: { trace: Trace; onClose: () => void }) {
  const p = usePalette();
  const { label, tone } = statusBadge(trace);
  const metrics = traceMetrics(trace);
  const folder = shortProjectPath(trace.folder);
  const tokens = [
    trace.inputTokens === undefined ? '' : `输入 ${compactCount(trace.inputTokens)}`,
    trace.cacheReadTokens === undefined ? '' : `缓存读取 ${compactCount(trace.cacheReadTokens)}`,
    trace.outputTokens === undefined ? '' : `输出 ${compactCount(trace.outputTokens)}`,
  ].filter(Boolean).join(' · ');
  return <Sheet title="单笔请求路由详情" onClose={onClose}>
    <View style={[styles.chips, styles.wrap]}><Chip label={label} tone={tone} /><FastBadge tier={trace.serviceTier} /></View>
    <Label weight="medium">{[trace.agentName || trace.agentId, folder, dateTimeLabel(trace.startedAt)].filter(Boolean).join(' · ')}</Label>
    <Label size={13} tone="muted">请求模型：{trace.requestedModel || '模型未知'}</Label>
    {(trace.servedModel || trace.servedProvider) && <Label size={13} tone="muted">实际使用：{routedModel(trace.servedProvider, trace.servedModel)}{trace.servedAccountLabel ? ` · ${trace.servedAccountLabel}` : ''}</Label>}
    {!!metrics && <Label tone="muted" size={12}>{metrics}</Label>}
    {trace.contextWindow ? <ContextBar data={trace.contextWindow} /> : <Card style={{ backgroundColor: p.soft }}>
      <Label weight="medium">上下文窗口占用</Label><Label tone="muted" size={13}>此请求未提供上下文窗口数据。</Label>
    </Card>}
    {trace.intentMatched && <Card style={{ backgroundColor: p.soft }}>
      <Label size={13} tone="muted" weight="medium">意图路由命中</Label>
      <Label>{trace.intentMatched}</Label>
    </Card>}
    <Card style={{ backgroundColor: p.soft }}>
      <Label size={13} tone="muted" weight="medium">逐跳尝试轨迹</Label>
      {trace.attempts.length === 0 && <Label tone="muted" size={13}>暂无尝试明细。</Label>}
      {trace.attempts.map((attempt, index) => <View key={index} style={styles.attempts} testID={`routing-attempt-${index}`}>
        <Label weight="medium" size={13}>{index + 1}. {attemptTarget(attempt)}</Label>
        <Label size={12} tone={attemptTone(attempt.status)}>{attemptStatus(attempt.status)}{attempt.ms === undefined ? '' : ` · ${durationLabel(attempt.ms)}`}</Label>
        {attempt.reason && <Label size={12} tone="muted">{attempt.reason}</Label>}
      </View>)}
      {!!tokens && <Label size={12} tone="muted">{tokens} Token</Label>}
    </Card>
  </Sheet>;
}

// Fixed identities from mockup 03 (blue, violet, emerald, amber), contrast-checked against the sheet's soft surface.
const CONTEXT_COLORS = {
  light: ['#3B82F6', '#6D28D9', '#059669', '#CC7306'],
  dark: ['#0EA5E9', '#8B5CF6', '#10B981', '#D97706'],
} as const;

function ContextBar({ data }: { data: NonNullable<Trace['contextWindow']> }) {
  const p = usePalette();
  const colors = CONTEXT_COLORS[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const parts = [
    { name: '系统', amount: data.systemTokens, color: colors[0] },
    { name: '工具定义', amount: data.toolsTokens, color: colors[1] },
    { name: '缓存命中', amount: data.cachedTokens, color: colors[2] },
    { name: '对话历史', amount: data.historyTokens, color: colors[3] },
  ];
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  const usage = data.limitTokens > 0 ? `${compactCount(data.usedTokens)} / ${compactCount(data.limitTokens)} · ${Math.round(data.usedTokens / data.limitTokens * 100)}%`
    : `${compactCount(data.usedTokens)} Token · 未提供上限`;
  return <Card style={{ backgroundColor: p.soft }}>
    <Label weight="bold">上下文窗口占用（{usage}）</Label>
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      testID="routing-context-bar" style={[styles.contextBar, !total && { backgroundColor: p.track }]}>
      {parts.filter(part => part.amount > 0).map(part => <View key={part.name} style={[styles.contextSegment, { flex: part.amount / total, backgroundColor: part.color }]} />)}
    </View>
    <View style={styles.legend}>
      {parts.map(part => {
        const share = total ? part.amount / total * 100 : 0;
        const shareLabel = share > 0 && share < 0.5 ? '<1%' : `${Math.round(share)}%`;
        return <View key={part.name} style={styles.legendItem}>
          <View style={[styles.swatch, { backgroundColor: part.color }]} />
          <Label size={12} tone="muted" style={styles.legendCopy}>{part.name} {shareLabel} · {compactCount(part.amount)}</Label>
        </View>;
      })}
    </View>
    {total !== data.usedTokens && <Label size={12} tone="muted">各项占比按已归类 Token 计算。</Label>}
  </Card>;
}

const TEMPLATES = [
  { kind: 'smart', title: 'smart · 难易智能分流' },
  { kind: 'thrifty', title: 'thrifty · 省钱优先' },
  { kind: 'steady', title: 'steady · 多厂商高可用容灾' },
] as const;

type CreateKind = ActionParams<'group.create'>['kind'];

function RouteState({ snapshot, run, onEdit }: Pick<ScreenProps, 'snapshot' | 'run'> & { onEdit: (group: RoutingGroup) => void }) {
  const p = usePalette();
  const { pending, execute } = useScreenAction(run);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const { routingGroups, seatHealth, groupTemplates } = snapshot;
  const readOnly = !!snapshot.allowedProvider;

  async function create(kind: CreateKind) {
    const trimmed = name.trim();
    if (trimmed.length > 80) { setError('路由组名称不能超过 80 个字符。'); return; }
    const known = new Set(routingGroups.map(group => group.id));
    const result = await execute('无法新建路由组', 'group.create', { kind, ...(trimmed ? { name: trimmed } : {}) });
    if (!result) return;
    setCreating(false);
    if (result.snapshot?.macInfo.macId !== snapshot.macInfo.macId) return;
    const added = result.snapshot.routingGroups.filter(group => !known.has(group.id));
    const created = added.length === 1 ? added[0] : added.find(group => trimmed && group.name === trimmed);
    if (created) onEdit(created);
  }

  return <>
    <ScrollView style={styles.screen} contentContainerStyle={styles.stateList} keyboardShouldPersistTaps="handled" testID="routing-state-list">
      <Card style={seatHealth.length > 0 ? { backgroundColor: p.warningSoft, borderColor: p.warning } : undefined}>
        <Label weight="bold" tone={seatHealth.length > 0 ? 'warning' : 'text'}>异常与冷却席位（{seatHealth.length}）</Label>
        {seatHealth.length === 0 && <Label tone="muted" size={13}>暂无异常或冷却席位。</Label>}
        {seatHealth.map((seat, index) => <View key={seat.restKey} style={[styles.seat, index > 0 && { borderTopColor: p.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 }]}>
          <View style={styles.seatCopy}>
            <Label weight="medium">{[seat.providerName || seat.providerId, seat.displayLabel].filter(Boolean).join(' · ')}</Label>
            <Label size={12} tone="warning">{[seat.state === 'resting' ? '冷却中' : '繁忙', seat.reason, seat.modelId].filter(Boolean).join(' · ')}</Label>
            {seat.loadPercent !== undefined && <Label size={12} tone="muted">负载 {seat.loadPercent}%</Label>}
            {seat.restUntil && <Label size={12} tone="muted">预计 {dateTimeLabel(seat.restUntil)} 恢复</Label>}
          </View>
          {!readOnly && seat.canUnrest && <Button label="立即恢复" disabled={pending} testID={`routing-unrest-${index}`}
            onPress={() => { void execute('无法恢复席位', 'seat.unrest', { restKey: seat.restKey }); }} />}
        </View>)}
        {pending && !creating && <ActivityIndicator color={p.primary} accessibilityLabel="正在同步到 Mac" />}
      </Card>
      <Section title="路由组编排" action={!readOnly ? <Chip label="+ 新建路由组" tone="primary" disabled={pending} testID="routing-create-group"
        onPress={() => { setName(''); setError(''); setCreating(true); }} /> : undefined} />
      {readOnly && <Label tone="muted" size={12}>供应商白名单模式：路由组仅供查看。</Label>}
      {routingGroups.length === 0 && <Card><Label tone="muted">{readOnly ? '暂无路由组。' : '暂无路由组。可从模板或空白创建。'}</Label></Card>}
      {routingGroups.map((group, index) => <ChoiceRow key={group.id} label={group.name || group.id}
        caption={`${group.rules.length} 条条件规则 · ${group.members.length} 个成员 · ${group.strategy}`}
        disclosure={!readOnly} disabled={pending || readOnly} testID={`routing-group-${index}`} onPress={() => onEdit(group)} />)}
    </ScrollView>
    {creating && !readOnly && <Sheet title="新建路由组" onClose={() => { if (!pending) setCreating(false); }}>
      <Field label="路由组名称（可选）" value={name} onChangeText={text => { setName(text); setError(''); }} placeholder="留空由 Mac 命名" testID="routing-create-name" />
      {!!error && <Label tone="danger">{error}</Label>}
      <Label weight="bold">从模板快速生成</Label>
      {TEMPLATES.map(fallback => {
        const template = groupTemplates.find(option => option.kind === fallback.kind);
        return <ChoiceRow key={fallback.kind} label={template?.title || fallback.title}
          caption={template?.ready ? template.summary : template?.missingHint || '本机暂不可用'}
          disabled={pending || !template?.ready} testID={`routing-create-${fallback.kind}`} onPress={() => { void create(fallback.kind); }} />;
      })}
      <Button label="空白创建" variant="secondary" disabled={pending} testID="routing-create-blank" onPress={() => { void create('blank'); }} />
      {pending && <ActivityIndicator color={p.primary} accessibilityLabel="正在新建路由组" />}
    </Sheet>}
  </>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8, gap: 8 },
  liveHeader: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, gap: 2 },
  liveBanner: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
  chips: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  wrap: { flexWrap: 'wrap' },
  list: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 24 },
  separator: { height: 8 },
  traceCard: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 4 },
  attempts: { gap: 2 },
  contextBar: { flexDirection: 'row', gap: 2, height: 14, borderRadius: 4 },
  contextSegment: { borderRadius: 4 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6 },
  legendItem: { width: '50%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingEnd: 6 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  legendCopy: { flexShrink: 1 },
  stateList: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  seat: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
  seatCopy: { flex: 1, minWidth: 0, gap: 4 },
});
