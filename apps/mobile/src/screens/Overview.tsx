import type { AgentModelSlot, ServiceTier } from '@magpie-mobile/protocol';
import { memo, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { EmptyIllustration, RingGauge } from '../charts';
import { BrandBadge, Icon, brandColor } from '../icons';
import { AnimatedChevron, CollapsibleSection, PulseDot, StaggeredItem, animateExpand, useReduceMotion } from '../motion';
import type { ScreenProps } from '../screenProps';
import { BadgePill, Button, Card, Chip, Field, Label, Section, Segmented, Sheet, StatTile, usePalette } from '../ui';
import { modelProviderPrefix, relativeTimeLabel, shortModelName } from './accountDisplay';
import { ChoiceRow, ModelChoices } from './ScreenModelPicker';
import { completeCost, costLabel } from './cost';
import { agentFilterCounts, filterAgents, isCustomSlotModel, summarizeExtraSlots } from './overviewHelpers';
import type { Agent, AgentFilter } from './overviewHelpers';
import { compactCount, dateTimeLabel, shortProjectPath, useScreenAction } from './screenHelpers';

type ModelSlot = { agentId: string; slotId?: string };
const MAIN_DEFAULT = '恢复 Agent 原生默认（断开网关）';
const FAST_LABEL = { priority: 'Fast', ultrafast: 'Ultrafast' } as const;

const FILTER_OPTIONS: ReadonlyArray<{ key: AgentFilter; label: string; icon: 'check-circle' | 'terminal' | 'alert' | 'layers' }> = [
  { key: 'connected', label: '接管中', icon: 'check-circle' },
  { key: 'installed', label: '已安装', icon: 'terminal' },
  { key: 'unconnected', label: '未接管', icon: 'alert' },
  { key: 'all', label: '全部', icon: 'layers' },
];

function slotModelLabel(slot: AgentModelSlot) {
  if (slot.allowSameAsMain && (!slot.currentModel || slot.currentModel === 'same')) return '跟随主模型';
  return shortModelName(slot.currentModel) || '槽位默认';
}

export function Overview({ snapshot, run }: ScreenProps) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const { pending, execute } = useScreenAction(run);
  // Native Agent and Profile commands update a global catalog.
  const readOnly = !!snapshot.allowedProvider;
  const [filter, setFilter] = useState<AgentFilter>('connected');
  const [expandedAgents, setExpandedAgents] = useState<ReadonlySet<string>>(() => new Set());
  const [picker, setPicker] = useState<ModelSlot>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileError, setProfileError] = useState('');

  const counts = useMemo(() => agentFilterCounts(snapshot.agents), [snapshot.agents]);
  const visibleAgents = useMemo(() => filterAgents(snapshot.agents, filter), [snapshot.agents, filter]);
  const sessions = useMemo(
    () => [...snapshot.recentSessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 20),
    [snapshot.recentSessions],
  );
  const runningSessions = useMemo(() => sessions.filter(s => s.activeState === 'running').length, [sessions]);
  const managedPercent = counts.installed > 0 ? (counts.connected / counts.installed) * 100 : 0;
  const allVisibleExpanded = visibleAgents.length > 0 && visibleAgents.every(a => expandedAgents.has(a.id));

  const pickerAgent = snapshot.agents.find(agent => agent.id === picker?.agentId);
  const pickerSlot = pickerAgent?.extraSlots.find(slot => slot.slotId === picker?.slotId);
  const special = pickerSlot
    ? pickerSlot.allowSameAsMain ? { model: 'same', label: '跟随主模型' } : { model: '', label: '恢复槽位默认' }
    : { model: '', label: MAIN_DEFAULT };
  const selectedModel = pickerSlot
    ? pickerSlot.allowSameAsMain && !pickerSlot.currentModel ? 'same' : pickerSlot.currentModel
    : pickerAgent?.currentModel;

  function toggleAgent(agentId: string) {
    animateExpand(reduced);
    setExpandedAgents(current => {
      const next = new Set(current);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }

  function toggleAllVisible() {
    animateExpand(reduced);
    setExpandedAgents(current => {
      const next = new Set(current);
      if (allVisibleExpanded) {
        for (const agent of visibleAgents) next.delete(agent.id);
      } else {
        for (const agent of visibleAgents) next.add(agent.id);
      }
      return next;
    });
  }

  function changeFilter(next: AgentFilter) {
    if (next === filter) return;
    animateExpand(reduced);
    setFilter(next);
  }

  async function setModel(model: string) {
    if (!picker || !pickerAgent?.installed || (picker.slotId !== undefined && !pickerSlot)) return;
    if (model === selectedModel) { setPicker(undefined); return; }
    const params = picker.slotId === undefined
      ? { agentId: picker.agentId, model }
      : { agentId: picker.agentId, slotId: picker.slotId, model };
    if (await execute('无法切换模型', 'agent.setModel', params)) setPicker(undefined);
  }

  function changeEffort(agent: Agent, effort: string, slot?: AgentModelSlot) {
    if (pending || !agent.installed || effort === (slot ? slot.effort : agent.effort)) return;
    const params = slot ? { agentId: agent.id, slotId: slot.slotId, effort } : { agentId: agent.id, effort };
    void execute('无法切换推理档位', 'agent.setEffort', params);
  }

  function toggleFast(agent: Agent) {
    if (pending || !agent.installed) return;
    const setTier = (tier: ServiceTier | 'off') => { void execute('无法切换加速档', 'agent.setServiceTier', { agentId: agent.id, tier }); };
    if (agent.serviceTier !== 'off') { setTier('off'); return; }
    const tiers = [...new Set(agent.supportedServiceTiers)];
    if (tiers.length > 1) {
      Alert.alert('选择加速档', undefined, [{ text: '取消', style: 'cancel' }, ...tiers.map(tier => ({ text: FAST_LABEL[tier], onPress: () => setTier(tier) }))]);
    } else if (tiers[0]) setTier(tiers[0]);
  }

  async function saveProfile() {
    const name = profileName.trim();
    if (!name || name.length > 80) { setProfileError('请输入 1–80 个字符的预设名称。'); return; }
    if (snapshot.profiles.some(profile => profile.name === name)) { setProfileError('已存在同名预设，请改用其他名称。'); return; }
    if (await execute('无法保存预设', 'profile.saveCurrent', { name })) setSavingProfile(false);
  }

  function deleteProfile(name: string) {
    if (pending) return;
    Alert.alert('删除预设？', `将删除「${name}」的配置快照。`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => { void execute('无法删除预设', 'profile.delete', { name }); } },
    ]);
  }

  const today = snapshot.usage.today;
  const todayCost = completeCost(today);

  const header = (
    <View style={styles.sections}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft} accessible accessibilityRole="header">
          <View style={[styles.headerBadge, { backgroundColor: p.primarySoft }]}>
            <Icon name="dashboard" size={18} color={p.primary} />
          </View>
          <View>
            <Label size={21} weight="bold">控制台</Label>
            <Label size={12} tone="muted">CLI 模型调度与会话监控</Label>
          </View>
        </View>
        {pending && <ActivityIndicator accessibilityLabel="正在同步到 Mac" color={p.primary} />}
      </View>

      <View renderToHardwareTextureAndroid style={styles.kpiRow}>
        <StatTile icon="terminal" label="接管 CLI" value={`${counts.connected}/${counts.installed}`}
          sub={counts.unconnected > 0 ? `${counts.unconnected} 未接管` : '全部已接管'} tone="primary"
          right={<RingGauge percent={managedPercent} size={42} strokeWidth={4.5} color={p.primary} label={`${Math.round(managedPercent)}%`} />} />
        <StatTile icon="activity" label="活跃会话" value={String(runningSessions)}
          sub={`近期共 ${sessions.length} 项`} tone={runningSessions > 0 ? 'success' : 'neutral'} />
        <StatTile icon="coins" label="今日用量" value={todayCost !== undefined ? costLabel(todayCost) : `${compactCount(today.inputTokens + today.outputTokens)}`}
          sub={`${compactCount(today.calls)} 次请求`} tone="warning" />
      </View>

      {readOnly && <Card style={{ backgroundColor: p.soft }}>
        <View style={styles.row}><Icon name="shield" size={15} color={p.muted} /><Label tone="muted" size={12}>供应商白名单模式：Agent 和整机预设仅供查看。</Label></View>
      </Card>}

      <View style={styles.block}>
        <Section title="整机配置预设" icon="bookmark" subtitle={!readOnly && snapshot.profiles.length > 0 ? '点按切换 · 长按删除' : undefined} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.profileBar}>
          {snapshot.profiles.map((profile, index) => <ProfilePill key={profile.name} label={profile.name} selected={profile.active}
            disabled={pending || readOnly} testID={`overview-profile-${index}`}
            onPress={() => { void execute('无法应用预设', 'profile.apply', { name: profile.name }); }}
            onDelete={readOnly ? undefined : () => deleteProfile(profile.name)} />)}
          {!readOnly && <ProfilePill label="保存当前" icon="plus" disabled={pending} testID="overview-save-profile"
            onPress={() => { setProfileName(''); setProfileError(''); setSavingProfile(true); }} />}
        </ScrollView>
      </View>

      <View style={styles.block}>
        <Section title="CLI 工具控制" icon="cpu" subtitle="点击卡片按模型渐进展开配置"
          action={visibleAgents.length > 0 ? (
            <Chip icon="chevron-down" label={allVisibleExpanded ? '收起全部' : '展开全部'}
              testID="overview-toggle-all" onPress={toggleAllVisible} />
          ) : undefined} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterBar}>
          {FILTER_OPTIONS.map(opt => (
            <Chip key={opt.key} icon={opt.icon} label={`${opt.label} (${counts[opt.key]})`}
              selected={filter === opt.key} testID={`overview-filter-${opt.key}`}
              onPress={() => changeFilter(opt.key)} />
          ))}
        </ScrollView>

        {visibleAgents.length === 0 ? (
          <Card style={styles.emptyCard}>
            <EmptyIllustration kind="agents" size={76} />
            <Label weight="bold" size={15}>
              {snapshot.agents.length === 0 ? '本机暂无 Agent'
                : filter === 'connected' ? '当前没有网关接管中的 CLI' : '该筛选下暂无 CLI 工具'}
            </Label>
            <Label tone="muted" size={12} style={styles.emptyCopy}>
              {filter === 'connected' && counts.installed > 0
                ? `本机共有 ${counts.installed} 个已安装 CLI，切换到「已安装」可查看并配置接入。`
                : '可在 Mac 端 Magpie 中启用并接管本地编码 CLI。'}
            </Label>
            {filter === 'connected' && counts.installed > 0 && (
              <Button icon="terminal" variant="secondary" label={`查看全部已安装 CLI（${counts.installed}）`}
                testID="overview-show-installed" onPress={() => changeFilter('installed')} />
            )}
            {filter !== 'all' && counts.installed === 0 && counts.all > 0 && (
              <Button icon="layers" variant="secondary" label={`查看全部（${counts.all}）`}
                onPress={() => changeFilter('all')} />
            )}
          </Card>
        ) : (
          visibleAgents.map(agent => (
            <AgentCard key={agent.id} agent={agent} expanded={expandedAgents.has(agent.id)}
              onToggle={() => toggleAgent(agent.id)} pending={pending || readOnly}
              openModel={slotId => setPicker({ agentId: agent.id, slotId })}
              changeEffort={(effort, slot) => changeEffort(agent, effort, slot)} toggleFast={() => toggleFast(agent)} />
          ))
        )}
      </View>

      <Section title="最近活跃会话" icon="folder" subtitle={`最近 ${sessions.length} 项工作区会话`} />
    </View>
  );

  return <>
    <FlatList style={styles.scroll} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={header} data={sessions} keyExtractor={item => item.sessionId}
      initialNumToRender={2} maxToRenderPerBatch={4} windowSize={5}
      renderItem={({ item, index }) => <SessionRow session={item} index={index} last={index === sessions.length - 1} />}
      ListEmptyComponent={<Card><View style={styles.emptyInline}>
        <Icon name="folder" size={20} color={p.muted} /><Label tone="muted">暂无最近活跃会话。</Label>
      </View></Card>} />

    {!readOnly && picker && pickerAgent && (picker.slotId === undefined || pickerSlot) && <Sheet
      title={`切换 ${pickerAgent.name} ${pickerSlot?.label || '主模型'}`}
      onClose={() => { if (!pending) setPicker(undefined); }}>
      <ModelChoices testID="overview-model" models={pickerAgent.availableModels} providers={snapshot.providers}
        selected={selectedModel} special={special} disabled={pending || !pickerAgent.installed} onSelect={model => { void setModel(model); }} />
      {pending && <ActivityIndicator accessibilityLabel="正在切换模型" color={p.primary} />}
    </Sheet>}

    {savingProfile && !readOnly && <Sheet title="保存当前配置" onClose={() => { if (!pending) setSavingProfile(false); }}>
      <Field label="预设名称" value={profileName} onChangeText={value => { setProfileName(value); setProfileError(''); }}
        placeholder="如：日常主力档" testID="overview-profile-name" />
      {!!profileError && <Label tone="danger">{profileError}</Label>}
      <Button icon="check" label={pending ? '正在保存…' : '保存预设'} disabled={pending} onPress={() => { void saveProfile(); }} testID="overview-profile-submit" />
    </Sheet>}
  </>;
}

const SessionRow = memo(function SessionRow({ session, index, last }: {
  session: ScreenProps['snapshot']['recentSessions'][number]; index: number; last: boolean;
}) {
  const p = usePalette();
  const running = session.activeState === 'running';
  return <View renderToHardwareTextureAndroid={!running} testID={`overview-session-${index}`}
    style={[styles.sessionPanel, { backgroundColor: p.surface, borderColor: p.border },
      index === 0 && styles.sessionFirst, last && styles.sessionLast]}>
    <View style={[styles.sessionRow, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border, paddingTop: 10 }]}>
      <BrandBadge id={session.agentId} label={session.agentName} kind="agent" size={32} />
      <View style={styles.sessionBody}>
        <View style={styles.sessionTitleRow}>
          <PulseDot color={running ? p.success : p.muted} active={running} size={7} />
          <Label weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
            {shortProjectPath(session.projectFolder) || '未命名项目'}
          </Label>
          <BadgePill label={running ? '进行中' : '空闲'} tone={running ? 'success' : 'neutral'} />
        </View>
        <View style={styles.sessionMetaRow}>
          <Label size={12} tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
            {session.agentName} · {shortModelName(session.model) || '模型未知'}
          </Label>
        </View>
        <View style={styles.sessionMetaRow}>
          <Label size={11} tone="muted">{compactCount(session.totalTokens)} tok</Label>
          <Label size={11} tone="muted">·</Label>
          <Label size={11} tone="muted">{relativeTimeLabel(session.updatedAt) || dateTimeLabel(session.updatedAt)}</Label>
        </View>
      </View>
      <View style={styles.sessionCost}>
        <Label size={13} weight="bold" tone={running && session.costComplete ? 'primary' : 'muted'}>
          {costLabel(completeCost(session))}
        </Label>
      </View>
    </View>
  </View>;
});

function ProfilePill({ label, icon, selected, disabled, onPress, onDelete, testID }: {
  label: string; icon?: 'plus' | 'bookmark'; selected?: boolean; disabled: boolean; onPress: () => void; onDelete?: () => void; testID: string;
}) {
  const p = usePalette();
  const fg = selected ? p.onPrimary : onDelete ? p.text : p.primary;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
    accessibilityHint={onDelete ? '点按应用预设，长按删除。' : undefined}
    accessibilityActions={onDelete ? [{ name: 'delete', label: '删除预设' }] : undefined}
    onAccessibilityAction={event => { if (!disabled && event.nativeEvent.actionName === 'delete') onDelete?.(); }}
    testID={testID} disabled={disabled} onPress={onPress} onLongPress={onDelete}
    style={({ pressed }) => [styles.pillTarget, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}
  >
    <View style={[styles.pill, {
      backgroundColor: selected ? p.primary : p.surface,
      borderColor: selected ? p.primary : p.border,
      borderStyle: onDelete ? 'solid' : 'dashed',
    }]}>
      <Icon name={icon ?? (selected ? 'check' : 'bookmark')} size={13} color={fg} strokeWidth={2} />
      <Label size={13} weight="medium" style={{ color: fg }}>{label}</Label>
    </View>
  </Pressable>;
}

function AgentCard({ agent, expanded, onToggle, pending, openModel, changeEffort, toggleFast }: {
  agent: Agent; expanded: boolean; onToggle: () => void; pending: boolean; openModel: (slotId?: string) => void;
  changeEffort: (effort: string, slot?: AgentModelSlot) => void; toggleFast: () => void;
}) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const [showMainEffort, setShowMainEffort] = useState(false);
  const [showExtraSlots, setShowExtraSlots] = useState(false);
  const [openSlotEffort, setOpenSlotEffort] = useState<string>();

  const disabled = pending || !agent.installed;
  const fast = agent.serviceTier !== 'off';
  const hasFast = fast || agent.supportedServiceTiers.length > 0;
  const efforts = [...new Set(agent.supportedEfforts.filter(Boolean))];
  const slotStats = summarizeExtraSlots(agent.extraSlots);
  const mainShort = shortModelName(agent.currentModel) || 'Agent 原生默认';
  const mainProvider = modelProviderPrefix(agent.currentModel);

  function toggleMainEffort() {
    animateExpand(reduced);
    setShowMainEffort(v => !v);
  }

  function toggleExtraSlots() {
    animateExpand(reduced);
    setShowExtraSlots(v => !v);
  }

  function toggleSlotEffort(slotId: string) {
    animateExpand(reduced);
    setOpenSlotEffort(current => current === slotId ? undefined : slotId);
  }

  return <Card style={expanded ? { borderColor: p.primary } : undefined}>
    <Pressable renderToHardwareTextureAndroid={!expanded} accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={`${agent.name}，${!agent.installed ? '未安装' : agent.connected ? '网关接管中' : '未接管'}，主模型 ${mainShort}`}
      testID={`overview-agent-toggle-${agent.id}`} onPress={onToggle}
      style={({ pressed }) => [styles.agentHeader, { opacity: pressed ? 0.78 : 1 }]}>
      <BrandBadge id={agent.id} label={agent.name} kind="agent" size={38} />
      <View style={styles.agentTitleArea}>
        <View style={styles.agentTitleLine}>
          <Label size={16} weight="bold" numberOfLines={1} style={{ flexShrink: 1 }}>{agent.name}</Label>
          <BadgePill
            label={!agent.installed ? '未安装' : agent.connected ? '接管中' : '未接管'}
            icon={!agent.installed ? undefined : agent.connected ? 'check-circle' : 'alert'}
            tone={agent.installed && agent.connected ? 'success' : 'neutral'}
          />
          {agent.installed && agent.requiresRestart && <BadgePill label="需重启" icon="refresh" tone="warning" />}
        </View>
        <View style={styles.summaryPills}>
          <View style={[styles.modelMiniPill, { backgroundColor: p.soft }]}>
            {!!mainProvider && <View style={[styles.providerDot, { backgroundColor: brandColor(mainProvider) }]} />}
            <Label size={12} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>{mainShort}</Label>
          </View>
          {!!agent.effort && <BadgePill icon="brain" label={agent.effort} tone="primary" />}
          {fast && <BadgePill icon="zap" label={agent.serviceTier === 'ultrafast' ? 'Ultrafast' : 'Fast'} tone="warning" />}
          {slotStats.total > 0 && (
            <BadgePill icon="layers" label={slotStats.customCount > 0 ? `${slotStats.total} 副槽 · ${slotStats.customCount} 自定义` : `${slotStats.total} 副槽`} />
          )}
        </View>
      </View>
      <View style={[styles.chevronCircle, { backgroundColor: expanded ? p.primarySoft : p.soft }]}>
        <AnimatedChevron expanded={expanded} color={expanded ? p.primary : p.muted} />
      </View>
    </Pressable>

    <CollapsibleSection expanded={expanded} style={[styles.agentBody, { borderTopColor: p.border }]}>
      <StaggeredItem index={0} style={styles.stageBlock}>
        <View style={styles.stageLabelRow}>
          <Icon name="cpu" size={13} color={p.primary} />
          <Label size={12} weight="medium" tone="muted">主模型</Label>
        </View>
        <ChoiceRow
          leading={mainProvider ? <BrandBadge id={mainProvider} label={mainProvider} size={28} /> : undefined}
          icon={mainProvider ? undefined : 'cpu'}
          label={mainShort}
          caption={agent.currentModel && agent.currentModel !== mainShort ? agent.currentModel : '点击切换主模型'}
          disclosure disabled={disabled} onPress={() => openModel()}
          testID={`overview-model-${agent.id}`}
          accessibilityLabel={`${agent.name} 主模型：${agent.currentModel || 'Agent 原生默认'}`}
        />
      </StaggeredItem>

      {(efforts.length > 0 || hasFast) && (
        <StaggeredItem index={1} style={styles.stageBlock}>
          <View style={styles.quickControlsRow}>
            {efforts.length > 0 && (
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: showMainEffort }}
                testID={`overview-effort-toggle-${agent.id}`} disabled={disabled} onPress={toggleMainEffort}
                style={({ pressed }) => [styles.expandPill, {
                  backgroundColor: showMainEffort ? p.primarySoft : p.soft,
                  borderColor: showMainEffort ? p.primary : p.border,
                  opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
                }]}>
                <Icon name="brain" size={14} color={showMainEffort || agent.effort ? p.primary : p.muted} />
                <Label size={13} weight="medium" tone={showMainEffort || agent.effort ? 'primary' : 'text'}>
                  推理档位：{agent.effort || '未设'}
                </Label>
                <AnimatedChevron expanded={showMainEffort} size={14} color={showMainEffort ? p.primary : p.muted} />
              </Pressable>
            )}
            {hasFast && (
              <Pressable accessibilityRole="switch" accessibilityLabel={`${agent.name} 加速档`}
                accessibilityState={{ checked: fast, disabled }} testID={`overview-fast-${agent.id}`}
                disabled={disabled} onPress={toggleFast}
                style={({ pressed }) => [styles.expandPill, {
                  borderColor: fast ? p.warning : p.border,
                  backgroundColor: fast ? p.warningSoft : p.soft,
                  opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
                }]}>
                <Icon name="zap" size={14} color={fast ? p.warning : p.muted} />
                <Label size={13} weight="medium" tone={fast ? 'warning' : 'muted'}>
                  {agent.serviceTier === 'ultrafast' ? 'Ultrafast' : 'Fast'}
                </Label>
              </Pressable>
            )}
          </View>
          <CollapsibleSection expanded={showMainEffort} style={styles.effortTray}>
            <EffortControl values={efforts} selected={agent.effort} disabled={disabled}
              testID={`overview-effort-${agent.id}`} onChange={effort => changeEffort(effort)} />
          </CollapsibleSection>
        </StaggeredItem>
      )}

      {agent.extraSlots.length > 0 && (
        <StaggeredItem index={2} style={styles.stageBlock}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showExtraSlots }}
            testID={`overview-slots-toggle-${agent.id}`} onPress={toggleExtraSlots}
            style={({ pressed }) => [styles.subSectionToggle, {
              backgroundColor: showExtraSlots ? p.primarySoft : p.soft,
              borderColor: showExtraSlots ? p.primary : p.border,
              opacity: pressed ? 0.75 : 1,
            }]}>
            <View style={styles.row}>
              <Icon name="layers" size={14} color={showExtraSlots ? p.primary : p.muted} />
              <Label size={13} weight="medium" tone={showExtraSlots ? 'primary' : 'text'}>
                副模型槽位（{slotStats.total}）
              </Label>
              {slotStats.customCount > 0 && <BadgePill label={`${slotStats.customCount} 自定义`} tone="primary" />}
            </View>
            <AnimatedChevron expanded={showExtraSlots} size={15} color={showExtraSlots ? p.primary : p.muted} />
          </Pressable>

          <CollapsibleSection expanded={showExtraSlots} style={styles.slotsList}>
            {agent.extraSlots.map((slot, idx) => {
              const slotEfforts = [...new Set(slot.supportedEfforts.filter(Boolean))];
              const effortOpen = openSlotEffort === slot.slotId;
              const custom = isCustomSlotModel(slot);
              const slotProv = modelProviderPrefix(slot.currentModel);
              return (
                <StaggeredItem key={slot.slotId} index={idx}>
                  <View style={[styles.slotCard, { backgroundColor: p.soft, borderColor: p.border }]}>
                    <View style={styles.slotTop}>
                      <View style={styles.row}>
                        <View style={[styles.providerDot, { backgroundColor: custom && slotProv ? brandColor(slotProv) : p.muted }]} />
                        <Label size={13} weight="bold">{slot.label}</Label>
                        {!custom && <BadgePill label="跟随" />}
                      </View>
                      {slotEfforts.length > 0 && (
                        <Pressable accessibilityRole="button" accessibilityState={{ expanded: effortOpen }}
                          testID={`overview-slot-effort-toggle-${agent.id}-${slot.slotId}`}
                          disabled={disabled} onPress={() => toggleSlotEffort(slot.slotId)}
                          style={({ pressed }) => [styles.miniEffortBtn, {
                            backgroundColor: effortOpen ? p.primarySoft : p.surface,
                            borderColor: effortOpen ? p.primary : p.border,
                            opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
                          }]}>
                          <Icon name="brain" size={12} color={effortOpen || slot.effort ? p.primary : p.muted} />
                          <Label size={11} weight="medium" tone={effortOpen || slot.effort ? 'primary' : 'muted'}>
                            {slot.effort || '推理档'}
                          </Label>
                          <AnimatedChevron expanded={effortOpen} size={12} color={effortOpen ? p.primary : p.muted} />
                        </Pressable>
                      )}
                    </View>
                    <ChoiceRow
                      label={slotModelLabel(slot)}
                      caption={custom && slot.currentModel !== slotModelLabel(slot) ? slot.currentModel : undefined}
                      disclosure disabled={disabled} onPress={() => openModel(slot.slotId)}
                      testID={`overview-model-${agent.id}-${slot.slotId}`}
                      accessibilityLabel={`${agent.name} ${slot.label}：${slotModelLabel(slot)}`}
                    />
                    {slotEfforts.length > 0 && (
                      <CollapsibleSection expanded={effortOpen} style={styles.slotEffortBody}>
                        <EffortControl values={slotEfforts} selected={slot.effort} disabled={disabled}
                          testID={`overview-effort-${agent.id}-${slot.slotId}`} onChange={effort => changeEffort(effort, slot)} />
                      </CollapsibleSection>
                    )}
                  </View>
                </StaggeredItem>
              );
            })}
          </CollapsibleSection>
        </StaggeredItem>
      )}

      {agent.installed && agent.requiresRestart && (
        <View style={[styles.restartNotice, { backgroundColor: p.warningSoft }]}>
          <Icon name="alert" size={14} color={p.warning} />
          <Label tone="warning" size={12}>修改后需在 Mac 上重启 {agent.name} 生效。</Label>
        </View>
      )}
    </CollapsibleSection>
  </Card>;
}

function EffortControl({ values, selected, disabled, onChange, testID }: {
  values: string[]; selected?: string; disabled: boolean; onChange: (value: string) => void; testID: string;
}) {
  const { fontScale } = useWindowDimensions();
  if (!values.length) return null;
  return <View testID={testID} pointerEvents={disabled ? 'none' : 'auto'} style={[styles.effort, disabled && styles.disabled]}>
    {values.length <= 3 && fontScale <= 1.2
      ? <Segmented values={values} selected={selected ?? ''} onChange={onChange} />
      : <View style={[styles.row, styles.wrap]}>{values.map(value => <Chip key={value} label={value} selected={value === selected}
        disabled={disabled} testID={`${testID}-${value}`} onPress={() => onChange(value)} />)}</View>}
  </View>;
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  page: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 28 },
  sections: { gap: 14, paddingBottom: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerBadge: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  kpiRow: { flexDirection: 'row', gap: 8 },
  block: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wrap: { flexWrap: 'wrap' },
  profileBar: { gap: 8, alignItems: 'center', paddingVertical: 2 },
  filterBar: { gap: 6, alignItems: 'center' },
  pillTarget: { minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center', alignSelf: 'flex-start' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, maxWidth: 260 },
  emptyCard: { alignItems: 'center', paddingVertical: 20, gap: 8 },
  emptyCopy: { textAlign: 'center', maxWidth: 280 },
  emptyInline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  agentHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  agentTitleArea: { flex: 1, minWidth: 0, gap: 5 },
  agentTitleLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  summaryPills: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  modelMiniPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, maxWidth: '100%' },
  providerDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  chevronCircle: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  agentBody: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 10 },
  stageBlock: { gap: 6 },
  stageLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  quickControlsRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  expandPill: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38, paddingHorizontal: 11, paddingVertical: 7, borderRadius: 12, borderWidth: 1 },
  effortTray: { paddingTop: 2 },
  effort: { gap: 4 },
  subSectionToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 42, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 11, borderWidth: 1 },
  slotsList: { gap: 8, paddingTop: 2 },
  slotCard: { borderWidth: 1, borderRadius: 12, padding: 10, gap: 8 },
  slotTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  miniEffortBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 14, borderWidth: 1, minHeight: 30 },
  slotEffortBody: { paddingTop: 2 },
  restartNotice: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10 },
  disabled: { opacity: 0.5 },
  sessionPanel: { paddingHorizontal: 14, paddingVertical: 5, borderLeftWidth: 1, borderRightWidth: 1 },
  sessionFirst: { paddingTop: 14, borderTopWidth: 1, borderTopLeftRadius: 15, borderTopRightRadius: 15 },
  sessionLast: { paddingBottom: 14, borderBottomWidth: 1, borderBottomLeftRadius: 15, borderBottomRightRadius: 15 },
  sessionRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sessionBody: { flex: 1, minWidth: 0, gap: 3 },
  sessionTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sessionMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  sessionCost: { alignItems: 'flex-end', flexShrink: 0 },
});
