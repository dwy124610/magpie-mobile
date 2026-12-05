import type { ActionParams } from '@magpie-mobile/protocol';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, SectionList, StyleSheet, View, useColorScheme } from 'react-native';
import { DonutChart, EmptyIllustration, MiniSparkline, PipelineDiagram, ProportionBar, RingGauge } from '../charts';
import { BrandBadge, Icon } from '../icons';
import { useClockValue } from '../clock';
import { AnimatedChevron, PulseDot, animateExpand, useReduceMotion } from '../motion';
import type { ScreenProps } from '../screenProps';
import { BadgePill, Button, Card, Chip, Field, Label, Section, Segmented, Sheet, usePalette } from '../ui';
import { formatAccountIdentity, relativeTimeLabel, shortModelName, strategyMeta } from './accountDisplay';
import { RoutingGroupEditor } from './RoutingGroupEditor';
import type { RoutingGroup } from './RoutingGroupEditor';
import { ChoiceRow } from './ScreenModelPicker';
import { costLabel } from './cost';
import {
  compactProjectLabel, extractTraceDimensions, groupTraces, hasRetry, isAbnormal, summarizeTraces, traceCachePercent, traceProjectKey, traceProviderKey,
} from './routingMetrics';
import type { Trace, TraceGroupMode, TraceStatusFilter } from './routingMetrics';
import { compactCount, dateTimeLabel, durationLabel, shortProjectPath, useScreenAction } from './screenHelpers';

const TABS = ['实时请求', '路由状态'] as const;
const [LIVE, STATE] = TABS;
const GROUP_LABELS: Record<TraceGroupMode, string> = { timeline: '时间流', project: '按项目', provider: '按供应商' };
type RoutingProps = ScreenProps & { onLiveChange?: (active: boolean) => void; shellHeader?: ReactNode };
type Attempt = Trace['attempts'][number];
type Tone = 'primary' | 'success' | 'warning' | 'danger';

// Fixed identities from mockup 03 (blue, violet, emerald, amber), contrast-checked against soft surface.
const CONTEXT_COLORS = {
  light: ['#3B82F6', '#6D28D9', '#059669', '#CC7306'],
  dark: ['#0EA5E9', '#8B5CF6', '#10B981', '#D97706'],
} as const;

export function Routing({ snapshot, traces, run, onLiveChange, shellHeader }: RoutingProps) {
  const p = usePalette();
  const [tab, setTab] = useState<(typeof TABS)[number]>(LIVE);
  const [editing, setEditing] = useState<RoutingGroup>();
  const displayTraces = useDeferredValue(traces);
  useEffect(() => { onLiveChange?.(tab === LIVE); }, [onLiveChange, tab]);
  useEffect(() => () => onLiveChange?.(false), [onLiveChange]);

  if (editing && tab === STATE) return <>
    {shellHeader}
    <RoutingGroupEditor key={editing.id} group={editing} snapshot={snapshot} run={run} onClose={() => setEditing(undefined)} />
  </>;
  const header = <>
    {shellHeader && <View style={styles.shellHeader}>{shellHeader}</View>}
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft} accessible accessibilityRole="header">
          <View style={[styles.headerBadge, { backgroundColor: p.primarySoft }]}>
            <Icon name="activity" size={18} color={p.primary} />
          </View>
          <View>
            <Label size={21} weight="bold">实时路由</Label>
            <Label size={12} tone="muted">{tab === LIVE ? '请求流量、模型命中与上下文透视' : '席位健康度与条件分流编排'}</Label>
          </View>
        </View>
      </View>
      <View testID="routing-mode">
        <Segmented values={TABS} selected={tab} onChange={value => setTab(value === STATE ? STATE : LIVE)} />
      </View>
    </View>
  </>;
  return tab === LIVE ? <LiveRequests header={header} traces={displayTraces} agents={snapshot.agents} />
    : <RouteState header={header} snapshot={snapshot} run={run} onEdit={setEditing} />;
}

function statusBadge(trace: Trace, now = Date.now()): { label: string; tone: Tone } {
  const last = trace.attempts[trace.attempts.length - 1]?.status;
  const reported = trace.httpStatus ?? (typeof last === 'number' ? last : undefined);
  const code = reported !== undefined && reported >= 100 && reported <= 599 ? reported : undefined;
  const codeLabel = code === undefined ? '' : ` · ${code}`;
  if (trace.status === 'in_flight') {
    return { tone: 'primary', label: `生成中 ${durationLabel(trace.durationMs ?? Math.max(0, now - Date.parse(trace.startedAt)))}` };
  }
  if (trace.status === 'error' || (code ?? 0) >= 400) return { tone: 'danger', label: `异常${codeLabel}` };
  if (hasRetry(trace)) return { tone: 'warning', label: `Failover${codeLabel}` };
  return { tone: 'success', label: code === undefined ? '成功' : `${code} 成功` };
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

function FastBadge({ tier, surfaceBg }: { tier: Trace['serviceTier']; surfaceBg?: boolean }) {
  return tier ? <BadgePill icon="zap" label={tier === 'priority' ? 'Fast' : 'Ultrafast'} tone="warning" surfaceBg={surfaceBg} /> : null;
}

const LiveRequests = memo(function LiveRequests({ traces, agents, header }: Pick<ScreenProps, 'traces'> & {
  agents: ScreenProps['snapshot']['agents']; header: ReactNode;
}) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const [statusFilter, setStatusFilter] = useState<TraceStatusFilter>('all');
  const [activeAgent, setActiveAgent] = useState<string>();
  const [activeProvider, setActiveProvider] = useState<string>();
  const [activeProject, setActiveProject] = useState<string>();
  const [groupMode, setGroupMode] = useState<TraceGroupMode>('timeline');
  const [richMode, setRichMode] = useState(true);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [opened, setOpened] = useState<Trace>();

  const dims = useMemo(() => extractTraceDimensions(traces.items, agents), [traces.items, agents]);
  const visible = useMemo(() => traces.items
    .filter(trace => {
      if (statusFilter === 'abnormal' && !isAbnormal(trace)) return false;
      if (statusFilter === 'in_flight' && trace.status !== 'in_flight') return false;
      if (activeAgent && trace.agentId !== activeAgent) return false;
      if (activeProvider && traceProviderKey(trace) !== activeProvider) return false;
      if (activeProject && traceProjectKey(trace) !== activeProject) return false;
      return true;
    })
    // mergeTraces already provides reverse chronological order within each status.
    .sort((a, b) => Number(b.status === 'in_flight') - Number(a.status === 'in_flight')),
    [traces.items, statusFilter, activeAgent, activeProvider, activeProject]);

  const summary = useMemo(() => summarizeTraces(visible), [visible]);
  const groups = useMemo(() => groupMode === 'timeline' ? [] : groupTraces(visible, groupMode), [visible, groupMode]);
  const hasAnyFilter = statusFilter !== 'all' || !!activeAgent || !!activeProvider || !!activeProject;

  const current = opened && traces.items.find(trace => trace.routeId === opened.routeId);
  const renderTrace = useCallback(({ item }: { item: Trace }) =>
    <TraceCard trace={item} rich={richMode} onOpen={setOpened} />, [richMode]);

  function clearFilters() {
    setStatusFilter('all');
    setActiveAgent(undefined);
    setActiveProvider(undefined);
    setActiveProject(undefined);
  }

  function toggleGroup(key: string) {
    animateExpand(reduced);
    setCollapsedGroups(currentSet => {
      const next = new Set(currentSet);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const headerControls = <>
    {header}
    <View style={styles.liveHeaderInner}>
      <View testID="routing-inflight" accessibilityLiveRegion="polite" style={[styles.liveBanner, { backgroundColor: p.primarySoft, borderColor: p.border }]}>
        <View style={styles.liveBannerLeft}>
          <PulseDot color={traces.inFlightCount > 0 ? p.primary : p.success} active size={8} />
          <Label weight="medium" tone="primary" size={13}>
            {traces.inFlightCount > 0 ? `${traces.inFlightCount} 笔生成中 · 实时监听` : `实时监听中 · 共 ${traces.items.length} 笔`}
          </Label>
        </View>
        <Pressable accessibilityRole="button" testID="routing-density-toggle"
          onPress={() => { animateExpand(reduced); setRichMode(v => !v); }}
          style={({ pressed }) => [styles.modeBtn, { backgroundColor: p.surface, borderColor: p.border, opacity: pressed ? 0.72 : 1 }]}>
          <Icon name={richMode ? 'grid' : 'list'} size={13} color={p.primary} />
          <Label size={12} weight="medium" tone="primary">{richMode ? '丰富' : '精简'}</Label>
        </Pressable>
      </View>

      {visible.length > 0 && (
        <Card style={styles.statsCard}>
          <View style={styles.statsRow}>
            <RingGauge percent={summary.successRate} size={52} strokeWidth={5}
              color={summary.errorCount > 0 ? p.warning : p.success}
              label={`${Math.round(summary.successRate)}%`} sublabel="成功" />
            <View style={styles.statsMiddle}>
              <View style={styles.statsNums}>
                <BadgePill icon="check-circle" label={`${summary.okCount} 成功`} tone="success" />
                {summary.failoverCount > 0 && <BadgePill icon="refresh" label={`${summary.failoverCount} 重试`} tone="warning" />}
                {summary.errorCount > 0 && <BadgePill icon="alert" label={`${summary.errorCount} 异常`} tone="danger" />}
              </View>
              <ProportionBar height={6} segments={[
                { key: 'ok', value: summary.okCount, color: p.success },
                { key: 'retry', value: summary.failoverCount, color: p.warning },
                { key: 'err', value: summary.errorCount, color: p.danger },
                { key: 'live', value: summary.inFlightCount, color: p.primary },
              ]} />
              <Label size={11} tone="muted" numberOfLines={1}>
                {[
                  summary.avgDurationMs !== undefined ? `均耗时 ${durationLabel(summary.avgDurationMs)}` : '',
                  summary.avgTtftMs !== undefined ? `TTFT ${durationLabel(summary.avgTtftMs)}` : '',
                  summary.avgCacheHitPercent !== undefined ? `缓存 ${Math.round(summary.avgCacheHitPercent)}%` : '',
                ].filter(Boolean).join(' · ') || '等待耗时数据'}
              </Label>
            </View>
            {summary.recentLatencies.length > 1 && (
              <View style={styles.sparkBox}>
                <MiniSparkline values={summary.recentLatencies} height={32} color={p.primary} />
                <Label size={10} tone="muted">近期延迟</Label>
              </View>
            )}
          </View>
        </Card>
      )}

      <View style={styles.groupSwitchRow}>
        <Segmented values={Object.values(GROUP_LABELS)} selected={GROUP_LABELS[groupMode]}
          onChange={value => {
            const next = (Object.keys(GROUP_LABELS) as TraceGroupMode[]).find(k => GROUP_LABELS[k] === value);
            if (next) { animateExpand(reduced); setGroupMode(next); }
          }} />
      </View>

      <FlatList horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}
        data={dims.projects} keyExtractor={project => project} initialNumToRender={2} maxToRenderPerBatch={3} windowSize={3}
        renderItem={({ item: project }) => <Chip icon="folder" label={project} displayLabel={compactProjectLabel(project)} selected={activeProject === project}
          testID={`routing-filter-project-${project}`} onPress={() => setActiveProject(before => before === project ? undefined : project)} />}
        ListHeaderComponent={<View style={styles.chips}>
        <Chip icon="layers" label="全部" selected={!hasAnyFilter} testID="routing-filter-all" onPress={clearFilters} />
        <Chip icon="alert" label="异常/重试" selected={statusFilter === 'abnormal'} testID="routing-filter-abnormal"
          onPress={() => setStatusFilter(before => before === 'abnormal' ? 'all' : 'abnormal')} />
        {traces.inFlightCount > 0 && (
          <Chip icon="zap" label={`生成中 (${traces.inFlightCount})`} selected={statusFilter === 'in_flight'} testID="routing-filter-inflight"
            onPress={() => setStatusFilter(before => before === 'in_flight' ? 'all' : 'in_flight')} />
        )}
        {dims.agents.map(({ id, name }) => (
          <Chip key={`agent-${id}`} icon="terminal" label={name} selected={activeAgent === id}
            testID={`routing-filter-agent-${id}`} onPress={() => setActiveAgent(before => before === id ? undefined : id)} />
        ))}
        {dims.providers.map(provider => (
          <Chip key={`prov-${provider}`} icon="cpu" label={provider} selected={activeProvider === provider}
            testID={`routing-filter-provider-${provider}`} onPress={() => setActiveProvider(before => before === provider ? undefined : provider)} />
        ))}
        </View>} />
    </View>
  </>;

  const emptyBlock = (
    <Card style={styles.emptyCard}>
      <EmptyIllustration kind="traces" size={76} />
      <Label weight="bold" size={15}>{hasAnyFilter ? '暂无符合筛选条件的请求' : '等待来自 Mac 的网关请求'}</Label>
      <Label tone="muted" size={12} style={{ textAlign: 'center' }}>
        {hasAnyFilter ? '可清除筛选条件查看全部实时请求。' : '当本机 CLI 发起推理请求时，这里会实时展示路由轨迹与上下文构成。'}
      </Label>
      {hasAnyFilter && <Button variant="secondary" label="清除筛选" onPress={clearFilters} />}
    </Card>
  );

  return <>
    {groupMode === 'timeline' ? (
      <FlatList style={styles.screen} contentContainerStyle={styles.list} testID="routing-live-list" keyboardShouldPersistTaps="handled"
        ListHeaderComponent={headerControls}
        data={visible} keyExtractor={trace => trace.routeId}
        ItemSeparatorComponent={TraceSeparator}
        ListEmptyComponent={emptyBlock}
        initialNumToRender={3} maxToRenderPerBatch={3} windowSize={5}
        renderItem={renderTrace} />
    ) : (
      <SectionList style={styles.screen} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" testID="routing-live-list"
        ListHeaderComponent={headerControls} ListEmptyComponent={emptyBlock}
        stickySectionHeadersEnabled={false} initialNumToRender={3} maxToRenderPerBatch={3} windowSize={5}
        sections={groups.map(group => ({ ...group, data: collapsedGroups.has(group.key) ? [] : group.items }))}
        keyExtractor={trace => trace.routeId} renderItem={renderTrace} ItemSeparatorComponent={TraceSeparator}
        renderSectionFooter={TraceSeparator}
        renderSectionHeader={({ section: group }) => {
          const expanded = !collapsedGroups.has(group.key);
          return (
            <View style={styles.groupBlock}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => toggleGroup(group.key)}
                style={({ pressed }) => [styles.groupHeader, { backgroundColor: p.surface, borderColor: p.border, opacity: pressed ? 0.78 : 1 }]}>
                {groupMode === 'provider'
                  ? <BrandBadge id={group.key} label={group.title} size={30} />
                  : <View style={[styles.folderIconBox, { backgroundColor: p.primarySoft }]}><Icon name="folder" size={16} color={p.primary} /></View>}
                <View style={styles.groupTitleCopy}>
                  <Label weight="bold" size={14} numberOfLines={1}>{group.title}</Label>
                  <Label size={11} tone="muted">
                    {group.count} 笔请求{group.avgMs !== undefined ? ` · 均耗时 ${durationLabel(group.avgMs)}` : ''}
                  </Label>
                </View>
                {group.abnormalCount > 0 && <BadgePill icon="alert" label={`${group.abnormalCount} 异常`} tone="warning" />}
                <AnimatedChevron expanded={expanded} color={p.muted} />
              </Pressable>
            </View>
          );
        }} />
    )}
    {opened && <TraceDetail trace={current || opened} onClose={() => setOpened(undefined)} />}
  </>;
});

function TraceSeparator() { return <View style={styles.separator} />; }

function RequestBadge({ trace, rich = false }: { trace: Trace; rich?: boolean }) {
  const label = useClockValue(now => statusBadge(trace, now).label);
  const { tone } = statusBadge(trace);
  return <BadgePill label={label} tone={tone} surfaceBg={rich && tone === 'warning'}
    icon={rich ? tone === 'success' ? 'check-circle' : tone === 'primary' ? 'zap' : 'alert' : undefined} />;
}

const TraceAge = memo(function TraceAge({ startedAt }: { startedAt: string }) {
  const label = useClockValue(now => relativeTimeLabel(startedAt, now));
  return label ? <Label size={11} tone="muted">{label}</Label> : null;
});

const TraceCard = memo(function TraceCard({ trace, rich, onOpen }: { trace: Trace; rich: boolean; onOpen: (trace: Trace) => void }) {
  const p = usePalette();
  const colors = CONTEXT_COLORS[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const badge = statusBadge(trace);
  const folder = shortProjectPath(trace.folder);
  const title = [trace.agentName || trace.agentId, folder].filter(Boolean).join(' · ');
  const servedFull = routedModel(trace.servedProvider, trace.servedModel);
  const servedShort = shortModelName(trace.servedModel || servedFull) || shortModelName(trace.requestedModel) || '模型未知';
  const requestedShort = shortModelName(trace.requestedModel);
  const modelChanged = Boolean(requestedShort && servedShort && requestedShort !== servedShort);
  const providerId = traceProviderKey(trace);
  const cachePct = traceCachePercent(trace);
  const border = badge.tone === 'success' ? p.border : p[badge.tone];
  const ctx = trace.contextWindow;
  const ctxPercent = ctx && ctx.limitTokens > 0 ? Math.min(100, Math.round((ctx.usedTokens / ctx.limitTokens) * 100)) : undefined;

  if (!rich) {
    return (
      <Pressable renderToHardwareTextureAndroid={trace.status !== 'in_flight'} accessibilityRole="button" accessibilityLabel={`${badge.label}，${title}，${servedFull || trace.requestedModel}`}
        accessibilityHint="查看路由详情" testID={`routing-trace-${trace.routeId}`} onPress={() => onOpen(trace)}
        style={({ pressed }) => [styles.traceCard, {
          borderColor: border, backgroundColor: badge.tone === 'warning' ? p.warningSoft : p.surface, opacity: pressed ? 0.72 : 1,
        }]}>
        <View style={styles.cardTop}>
          <BrandBadge id={trace.agentId} label={trace.agentName} kind="agent" size={24} />
          <Label weight="bold" size={13} numberOfLines={1} style={{ flex: 1 }}>{compactProjectLabel(title)}</Label>
          <RequestBadge trace={trace} />
        </View>
        <View style={styles.compactBottom}>
          <Label size={12} tone="muted" numberOfLines={1} style={{ flex: 1 }}>
            → {servedShort}{trace.servedAccountLabel ? ` · ${trace.servedAccountLabel}` : ''}
          </Label>
          <Label size={11} tone="muted">
            {[trace.durationMs !== undefined ? durationLabel(trace.durationMs) : '', trace.costUsd !== undefined ? costLabel(trace.costUsd) : ''].filter(Boolean).join(' · ')}
          </Label>
        </View>
      </Pressable>
    );
  }

  return (
    <Pressable accessibilityRole="button"
      accessibilityLabel={`${badge.label}，${title}，${servedFull || trace.requestedModel}`}
      accessibilityHint="查看路由详情" testID={`routing-trace-${trace.routeId}`} onPress={() => onOpen(trace)}
      style={({ pressed }) => [styles.traceCard, {
        borderColor: border,
        backgroundColor: badge.tone === 'warning' ? p.warningSoft : p.surface,
        opacity: pressed ? 0.76 : 1,
      }]}>
      <View style={styles.cardTop}>
        <BrandBadge id={trace.agentId} label={trace.agentName} kind="agent" size={30} />
        <View style={styles.cardHeadCopy}>
          <View style={styles.inlineRow}>
            <Label weight="bold" size={14} numberOfLines={1} style={{ flexShrink: 1 }}>{trace.agentName || trace.agentId}</Label>
            <TraceAge startedAt={trace.startedAt} />
          </View>
          <View style={styles.inlineRow}>
            <Icon name="folder" size={12} color={p.muted} />
            <Label size={12} tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>{compactProjectLabel(folder) || '未标注项目'}</Label>
          </View>
        </View>
        <View style={styles.badgeCol}>
          <RequestBadge trace={trace} rich />
          <FastBadge tier={trace.serviceTier} surfaceBg={badge.tone === 'warning'} />
        </View>
      </View>

      <View style={[styles.routeStrip, { backgroundColor: badge.tone === 'warning' ? p.surface : p.soft }]}>
        <View style={styles.routeModelLine}>
          {modelChanged && (
            <>
              <Label size={12} tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>{requestedShort}</Label>
              <Icon name="arrow-right" size={13} color={p.muted} />
            </>
          )}
          <BrandBadge id={providerId} label={providerId} size={20} />
          <Label size={13} weight="bold" numberOfLines={1} style={{ flexShrink: 1 }}>{servedShort}</Label>
        </View>
        <View style={[styles.chips, styles.wrap]}>
          {!!trace.servedAccountLabel && <BadgePill icon="user" label={trace.servedAccountLabel} tone="primary" />}
          {!!trace.intentMatched && <BadgePill icon="sparkles" label={`意图：${trace.intentMatched}`} tone="success" />}
          {!!trace.maskedCount && <BadgePill icon="shield" label={`脱敏 ${trace.maskedCount} 处`} />}
        </View>
      </View>

      <View style={[styles.metricsGrid, styles.wrap]}>
        {trace.durationMs !== undefined && (
          <View style={styles.metricChip}>
            <Icon name="clock" size={12} color={p.muted} />
            <Label size={12} weight="medium">{durationLabel(trace.durationMs)}</Label>
          </View>
        )}
        {trace.ttftMs !== undefined && (
          <View style={styles.metricChip}>
            <Icon name="zap" size={12} color={trace.ttftMs > 1500 ? p.warning : p.primary} />
            <Label size={12} tone={trace.ttftMs > 1500 ? 'warning' : 'muted'}>TTFT {durationLabel(trace.ttftMs)}</Label>
          </View>
        )}
        {(trace.inputTokens !== undefined || trace.outputTokens !== undefined) && (
          <View style={styles.metricChip}>
            <Icon name="hash" size={12} color={p.muted} />
            <Label size={12} tone="muted">
              入 {compactCount(trace.inputTokens ?? 0)} / 出 {compactCount(trace.outputTokens ?? 0)}
            </Label>
          </View>
        )}
        {cachePct !== undefined && cachePct > 0 && (
          <BadgePill label={`缓存 ${cachePct}%`} tone="success" />
        )}
        {trace.costUsd !== undefined && (
          <View style={styles.metricChip}>
            <Icon name="coins" size={12} color={p.muted} />
            <Label size={12} weight="medium">{costLabel(trace.costUsd)}</Label>
          </View>
        )}
      </View>

      {ctx && (
        <View style={styles.miniContext}>
          <View style={styles.miniContextHead}>
            <Label size={11} tone="muted">上下文窗口</Label>
            <Label size={11} weight="medium" tone={ctxPercent !== undefined && ctxPercent >= 80 ? 'warning' : 'muted'}>
              {compactCount(ctx.usedTokens)}{ctx.limitTokens > 0 ? ` / ${compactCount(ctx.limitTokens)} (${ctxPercent}%)` : ' tok'}
            </Label>
          </View>
          <ProportionBar height={5} segments={[
            { key: 'sys', value: ctx.systemTokens, color: colors[0] },
            { key: 'tools', value: ctx.toolsTokens, color: colors[1] },
            { key: 'cache', value: ctx.cachedTokens, color: colors[2] },
            { key: 'hist', value: ctx.historyTokens, color: colors[3] },
          ]} />
        </View>
      )}

      {(isAbnormal(trace) || trace.attempts.length > 1) && trace.attempts.length > 0 && (
        <View style={[styles.attemptsStrip, { borderTopColor: p.border }]}>
          {trace.attempts.slice(0, 3).map((attempt, index) => {
            const tone = attemptTone(attempt.status);
            return (
              <View key={index} style={styles.attemptRow}>
                <View style={[styles.hopDot, { backgroundColor: p[tone] }]} />
                <Label size={12} tone={tone} numberOfLines={1} style={{ flex: 1 }}>
                  #{index + 1} {attemptTarget(attempt)} · {attemptStatus(attempt.status)}{attempt.reason ? ` (${attempt.reason})` : ''}
                </Label>
                {attempt.ms !== undefined && <Label size={11} tone="muted">{durationLabel(attempt.ms)}</Label>}
              </View>
            );
          })}
          {trace.attempts.length > 3 && <Label tone="muted" size={11}>另有 {trace.attempts.length - 3} 次尝试 · 点按查看详情</Label>}
        </View>
      )}
    </Pressable>
  );
});

function TraceDetail({ trace, onClose }: { trace: Trace; onClose: () => void }) {
  const p = usePalette();
  const { label, tone } = statusBadge(trace);
  const folder = shortProjectPath(trace.folder);
  const cachePct = traceCachePercent(trace);
  const tokens = [
    trace.inputTokens === undefined ? '' : `输入 ${compactCount(trace.inputTokens)}`,
    trace.cacheReadTokens === undefined ? '' : `缓存读取 ${compactCount(trace.cacheReadTokens)}${cachePct !== undefined ? ` (${cachePct}%)` : ''}`,
    trace.outputTokens === undefined ? '' : `输出 ${compactCount(trace.outputTokens)}`,
  ].filter(Boolean).join(' · ');

  return <Sheet title="单笔请求路由详情" onClose={onClose}>
    <View style={[styles.chips, styles.wrap]}>
      <BadgePill label={label} tone={tone} icon={tone === 'success' ? 'check-circle' : 'alert'} />
      <FastBadge tier={trace.serviceTier} />
      {!!trace.maskedCount && <BadgePill icon="shield" label={`脱敏 ${trace.maskedCount} 处`} />}
    </View>
    <Card style={{ backgroundColor: p.soft }}>
      <View style={styles.cardTop}>
        <BrandBadge id={trace.agentId} label={trace.agentName} kind="agent" size={34} />
        <View style={styles.cardHeadCopy}>
          <Label weight="bold">{trace.agentName || trace.agentId}{folder ? ` · ${folder}` : ''}</Label>
          <Label size={12} tone="muted">{dateTimeLabel(trace.startedAt)}</Label>
        </View>
      </View>
      <View style={styles.detailKv}>
        <Label size={12} tone="muted">请求模型</Label>
        <Label size={13} weight="medium">{trace.requestedModel || '模型未知'}</Label>
      </View>
      {(trace.servedModel || trace.servedProvider) && (
        <View style={styles.detailKv}>
          <Label size={12} tone="muted">实际命中</Label>
          <Label size={13} weight="bold" tone="primary">
            {routedModel(trace.servedProvider, trace.servedModel)}
          </Label>
        </View>
      )}
      {!!trace.servedAccountLabel && (
        <View style={styles.detailKv}>
          <Label size={12} tone="muted">使用账号</Label>
          <BadgePill icon="user" label={trace.servedAccountLabel} tone="primary" />
        </View>
      )}
      <View style={[styles.metricsGrid, styles.wrap]}>
        {trace.durationMs !== undefined && <BadgePill icon="clock" label={`耗时 ${durationLabel(trace.durationMs)}`} />}
        {trace.ttftMs !== undefined && <BadgePill icon="zap" label={`TTFT ${durationLabel(trace.ttftMs)}`} />}
        {trace.costUsd !== undefined && <BadgePill icon="coins" label={costLabel(trace.costUsd)} />}
      </View>
      {!!tokens && <Label size={12} tone="muted">{tokens}</Label>}
    </Card>

    {trace.contextWindow ? <ContextBar data={trace.contextWindow} /> : (
      <Card style={{ backgroundColor: p.soft }}>
        <View style={styles.inlineRow}><Icon name="bar-chart" size={15} color={p.muted} /><Label weight="medium">上下文窗口占用</Label></View>
        <Label tone="muted" size={13}>此请求未提供上下文窗口数据。</Label>
      </Card>
    )}

    {trace.intentMatched && (
      <Card style={{ backgroundColor: p.soft }}>
        <View style={styles.inlineRow}><Icon name="sparkles" size={15} color={p.success} /><Label size={13} tone="muted" weight="medium">意图路由命中</Label></View>
        <Label weight="medium">{trace.intentMatched}</Label>
      </Card>
    )}

    <Card style={{ backgroundColor: p.soft }}>
      <View style={styles.inlineRow}><Icon name="git-branch" size={15} color={p.primary} /><Label size={13} tone="muted" weight="medium">逐跳尝试轨迹（{trace.attempts.length}）</Label></View>
      {trace.attempts.length === 0 && <Label tone="muted" size={13}>暂无尝试明细。</Label>}
      {trace.attempts.map((attempt, index) => {
        const hopTone = attemptTone(attempt.status);
        const last = index === trace.attempts.length - 1;
        return (
          <View key={index} style={styles.timelineRow} testID={`routing-attempt-${index}`}>
            <View style={styles.timelineRail}>
              <View style={[styles.timelineDot, { backgroundColor: p[hopTone] }]} />
              {!last && <View style={[styles.timelineLine, { backgroundColor: p.border }]} />}
            </View>
            <View style={styles.timelineBody}>
              <View style={styles.inlineRow}>
                <BrandBadge id={attempt.provider} label={attempt.provider} size={20} />
                <Label weight="medium" size={13} style={{ flex: 1 }}>{routedModel(attempt.provider, attempt.model) || '模型未知'}</Label>
              </View>
              {!!attempt.accountLabel && <BadgePill icon="user" label={attempt.accountLabel} />}
              <Label size={12} tone={hopTone}>
                {attemptStatus(attempt.status)}{attempt.ms === undefined ? '' : ` · ${durationLabel(attempt.ms)}`}
              </Label>
              {!!attempt.reason && <Label size={12} tone="muted">原因：{attempt.reason}</Label>}
            </View>
          </View>
        );
      })}
    </Card>
  </Sheet>;
}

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
  const pct = data.limitTokens > 0 ? Math.round((data.usedTokens / data.limitTokens) * 100) : undefined;
  const usage = data.limitTokens > 0 ? `${compactCount(data.usedTokens)} / ${compactCount(data.limitTokens)} · ${pct}%`
    : `${compactCount(data.usedTokens)} Token · 未提供上限`;

  return <Card style={{ backgroundColor: p.soft }}>
    <View style={styles.contextTop}>
      <DonutChart size={68} strokeWidth={9}
        segments={parts.map(part => ({ key: part.name, value: part.amount, color: part.color }))}
        centerValue={pct !== undefined ? `${pct}%` : compactCount(data.usedTokens)}
        centerLabel={pct !== undefined ? '占用' : 'tok'} />
      <View style={styles.cardHeadCopy}>
        <Label weight="bold">上下文窗口构成</Label>
        <Label size={12} tone="muted">{usage}</Label>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          testID="routing-context-bar" style={[styles.contextBar, !total && { backgroundColor: p.track }]}>
          {parts.filter(part => part.amount > 0).map(part => (
            <View key={part.name} style={[styles.contextSegment, { flex: part.amount / total, backgroundColor: part.color }]} />
          ))}
        </View>
      </View>
    </View>
    <View style={styles.legend}>
      {parts.map(part => {
        const share = total ? (part.amount / total) * 100 : 0;
        const shareLabel = share > 0 && share < 0.5 ? '<1%' : `${Math.round(share)}%`;
        return <View key={part.name} style={styles.legendItem}>
          <View style={[styles.swatch, { backgroundColor: part.color }]} />
          <Label size={12} tone="muted" style={styles.legendCopy}>{part.name} {shareLabel} · {compactCount(part.amount)}</Label>
        </View>;
      })}
    </View>
    {total !== data.usedTokens && <Label size={11} tone="muted">各项占比按已归类 Token 计算。</Label>}
  </Card>;
}

const TEMPLATES = [
  { kind: 'smart', title: 'smart · 难易智能分流', icon: 'sparkles' as const },
  { kind: 'thrifty', title: 'thrifty · 省钱优先', icon: 'coins' as const },
  { kind: 'steady', title: 'steady · 多厂商高可用容灾', icon: 'shield' as const },
] as const;

type CreateKind = ActionParams<'group.create'>['kind'];

function RouteState({ snapshot, run, onEdit, header }: Pick<ScreenProps, 'snapshot' | 'run'> & {
  onEdit: (group: RoutingGroup) => void; header: ReactNode;
}) {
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
      <View>{header}</View>
      <Card style={seatHealth.length > 0 ? { backgroundColor: p.warningSoft, borderColor: p.warning } : undefined}>
        <View style={styles.inlineRow}>
          <Icon name={seatHealth.length > 0 ? 'alert' : 'check-circle'} size={17} color={seatHealth.length > 0 ? p.warning : p.success} />
          <Label weight="bold" tone={seatHealth.length > 0 ? 'warning' : 'text'}>异常与冷却席位（{seatHealth.length}）</Label>
        </View>
        {seatHealth.length === 0 && <Label tone="muted" size={13}>全部号池席位健康，暂无冷却或过载账号。</Label>}
        {seatHealth.map((seat, index) => {
          const identity = formatAccountIdentity(snapshot.quotas.find(quota => quota.accountPin === seat.accountPin) ?? seat);
          return <View key={seat.restKey} style={[styles.seat, index > 0 && { borderTopColor: p.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 }]}>
            <BrandBadge id={seat.providerId} label={seat.providerName} size={32} />
            <View style={styles.seatCopy}>
              <Label weight="bold" numberOfLines={1}>{seat.providerName || seat.providerId} · {identity.primary}</Label>
              {!!identity.secondary && <Label size={11} tone="muted" numberOfLines={1}>{identity.secondary}</Label>}
              <View style={[styles.chips, styles.wrap]}>
                <BadgePill icon={seat.state === 'resting' ? 'clock' : 'flame'} surfaceBg
                  label={[seat.state === 'resting' ? '冷却中' : '繁忙', seat.reason].filter(Boolean).join(' · ')}
                  tone="warning" />
                {!!seat.modelId && <BadgePill label={shortModelName(seat.modelId)} surfaceBg />}
              </View>
              {seat.restUntil && <Label size={11} tone="muted">预计 {dateTimeLabel(seat.restUntil)} 恢复</Label>}
            </View>
            <View style={styles.seatRight}>
              {seat.loadPercent !== undefined && (
                <RingGauge percent={seat.loadPercent} size={42} strokeWidth={4.5} color={p.warning} label={`${Math.round(seat.loadPercent)}%`} />
              )}
              {!readOnly && seat.canUnrest && (
                <Button icon="refresh" label="恢复" disabled={pending} testID={`routing-unrest-${index}`}
                  onPress={() => { void execute('无法恢复席位', 'seat.unrest', { restKey: seat.restKey }); }} />
              )}
            </View>
          </View>;
        })}
        {pending && !creating && <ActivityIndicator color={p.primary} accessibilityLabel="正在同步到 Mac" />}
      </Card>

      <Section title="路由组编排" icon="git-branch" subtitle="按条件智能分流与兜底轮询"
        action={!readOnly ? <Chip icon="plus" label="新建路由组" tone="primary" disabled={pending} testID="routing-create-group"
          onPress={() => { setName(''); setError(''); setCreating(true); }} /> : undefined} />
      {readOnly && <Label tone="muted" size={12}>供应商白名单模式：路由组仅供查看。</Label>}
      {routingGroups.length === 0 && (
        <Card style={styles.emptyCard}>
          <EmptyIllustration kind="traces" size={68} />
          <Label tone="muted">{readOnly ? '暂无路由组。' : '暂无路由组，可从官方模板一键生成。'}</Label>
        </Card>
      )}
      {routingGroups.map((group, index) => {
        const meta = strategyMeta(group.strategy);
        return (
          <Pressable key={group.id} testID={`routing-group-${index}`} accessibilityRole="button"
            disabled={pending || readOnly} onPress={() => onEdit(group)}
            style={({ pressed }) => ({ opacity: pending || readOnly ? 0.65 : pressed ? 0.78 : 1 })}>
            <Card>
              <View style={styles.cardTop}>
                <View style={[styles.folderIconBox, { backgroundColor: p.primarySoft }]}>
                  <Icon name="git-branch" size={16} color={p.primary} />
                </View>
                <View style={styles.cardHeadCopy}>
                  <Label size={15} weight="bold">{group.name || group.id}</Label>
                  <Label size={12} tone="muted">{meta.description}</Label>
                </View>
                {!readOnly && <Icon name="chevron-right" size={18} color={p.muted} />}
              </View>
              <PipelineDiagram rulesCount={group.rules.length} strategyLabel={meta.shortTitle} membersCount={group.members.length} />
            </Card>
          </Pressable>
        );
      })}
    </ScrollView>

    {creating && !readOnly && <Sheet title="新建路由组" onClose={() => { if (!pending) setCreating(false); }}>
      <Field label="路由组名称（可选）" value={name} onChangeText={text => { setName(text); setError(''); }} placeholder="留空由 Mac 命名" testID="routing-create-name" />
      {!!error && <Label tone="danger">{error}</Label>}
      <Label weight="bold">从模板快速生成</Label>
      {TEMPLATES.map(fallback => {
        const template = groupTemplates.find(option => option.kind === fallback.kind);
        return <ChoiceRow key={fallback.kind} icon={fallback.icon} label={template?.title || fallback.title}
          caption={template?.ready ? template.summary : template?.missingHint || '本机暂不可用'}
          disabled={pending || !template?.ready} testID={`routing-create-${fallback.kind}`} onPress={() => { void create(fallback.kind); }} />;
      })}
      <Button icon="plus" label="空白创建" variant="secondary" disabled={pending} testID="routing-create-blank" onPress={() => { void create('blank'); }} />
      {pending && <ActivityIndicator color={p.primary} accessibilityLabel="正在新建路由组" />}
    </Sheet>}
  </>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  shellHeader: { marginHorizontal: -16 },
  header: { paddingTop: 4, paddingBottom: 8, gap: 10 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerBadge: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  liveHeaderInner: { gap: 8, paddingBottom: 8 },
  liveBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  liveBannerLeft: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  modeBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1 },
  statsCard: { padding: 12 },
  statsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statsMiddle: { flex: 1, minWidth: 0, gap: 6 },
  statsNums: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  sparkBox: { alignItems: 'center', gap: 2, width: 72 },
  groupSwitchRow: { paddingVertical: 1 },
  chips: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  wrap: { flexWrap: 'wrap' },
  list: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 28 },
  separator: { height: 10 },
  emptyCard: { alignItems: 'center', paddingVertical: 20, gap: 8 },
  groupBlock: { marginBottom: 10, gap: 8 },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 13, borderWidth: 1 },
  groupTitleCopy: { flex: 1, minWidth: 0, gap: 2 },
  groupItems: { gap: 8 },
  folderIconBox: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  traceCard: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 8 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  cardHeadCopy: { flex: 1, minWidth: 0, gap: 2 },
  badgeCol: { alignItems: 'flex-end', gap: 4, flexShrink: 0 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  compactBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  routeStrip: { borderRadius: 10, padding: 9, gap: 6 },
  routeModelLine: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  metricsGrid: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  metricChip: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  miniContext: { gap: 4 },
  miniContextHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  attemptsStrip: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 7, gap: 4 },
  attemptRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hopDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  detailKv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  timelineRow: { flexDirection: 'row', gap: 10 },
  timelineRail: { width: 14, alignItems: 'center' },
  timelineDot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  timelineLine: { width: 2, flex: 1, marginVertical: 3 },
  timelineBody: { flex: 1, gap: 3, paddingBottom: 10 },
  contextTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  contextBar: { flexDirection: 'row', gap: 2, height: 10, borderRadius: 5, marginTop: 4 },
  contextSegment: { borderRadius: 4 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6 },
  legendItem: { width: '50%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingEnd: 6 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  legendCopy: { flexShrink: 1 },
  stateList: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 28, gap: 10 },
  seat: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'space-between' },
  seatCopy: { flex: 1, minWidth: 0, gap: 4 },
  seatRight: { alignItems: 'flex-end', gap: 6 },
});
