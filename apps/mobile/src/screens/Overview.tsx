import type { AgentModelSlot, MagpieStateSnapshot, ServiceTier } from '@magpie-mobile/protocol';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { ScreenProps } from '../screenProps';
import { Button, Card, Chip, Field, Label, Section, Segmented, Sheet, usePalette } from '../ui';
import { ChoiceRow, ModelChoices } from './ScreenModelPicker';
import { completeCost, costLabel } from './cost';
import { dateTimeLabel, shortProjectPath, useScreenAction } from './screenHelpers';

type Agent = MagpieStateSnapshot['agents'][number];
type ModelSlot = { agentId: string; slotId?: string };
const MAIN_DEFAULT = '恢复 Agent 原生默认（断开网关）';
const FAST_LABEL = { priority: 'Fast', ultrafast: 'Ultrafast' } as const;

function slotModelLabel(slot: AgentModelSlot) {
  if (slot.allowSameAsMain && (!slot.currentModel || slot.currentModel === 'same')) return '同主模型';
  return slot.currentModel || '槽位默认';
}

export function Overview({ snapshot, run }: ScreenProps) {
  const p = usePalette();
  const { pending, execute } = useScreenAction(run);
  // Native Agent and Profile commands update a global catalog.
  const readOnly = !!snapshot.allowedProvider;
  const [picker, setPicker] = useState<ModelSlot>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileError, setProfileError] = useState('');
  const sessions = useMemo(() => [...snapshot.recentSessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 20), [snapshot.recentSessions]);

  const pickerAgent = snapshot.agents.find(agent => agent.id === picker?.agentId);
  const pickerSlot = pickerAgent?.extraSlots.find(slot => slot.slotId === picker?.slotId);
  const special = pickerSlot
    ? pickerSlot.allowSameAsMain ? { model: 'same', label: '跟随主模型' } : { model: '', label: '恢复槽位默认' }
    : { model: '', label: MAIN_DEFAULT };
  const selectedModel = pickerSlot
    ? pickerSlot.allowSameAsMain && !pickerSlot.currentModel ? 'same' : pickerSlot.currentModel
    : pickerAgent?.currentModel;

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

  return <>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.row}>
        <View accessible accessibilityRole="header"><Label size={22} weight="bold">控制台</Label></View>
        {pending && <ActivityIndicator accessibilityLabel="正在同步到 Mac" color={p.primary} />}
      </View>
      {readOnly && <Label tone="muted" size={12}>供应商白名单模式：Agent 和整机预设仅供查看。</Label>}
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.profileBar}>
          {snapshot.profiles.map((profile, index) => <ProfilePill key={profile.name} label={profile.name} selected={profile.active}
            disabled={pending || readOnly} testID={`overview-profile-${index}`}
            onPress={() => { void execute('无法应用预设', 'profile.apply', { name: profile.name }); }}
            onDelete={readOnly ? undefined : () => deleteProfile(profile.name)} />)}
          {!readOnly && <ProfilePill label="+ 保存当前" disabled={pending} testID="overview-save-profile"
            onPress={() => { setProfileName(''); setProfileError(''); setSavingProfile(true); }} />}
        </ScrollView>
        {!readOnly && snapshot.profiles.length > 0 && <Label tone="muted" size={12}>长按预设可删除</Label>}
      </View>
      {snapshot.agents.length === 0 && <Card><Label tone="muted">本机暂无 Agent。</Label></Card>}
      {snapshot.agents.map(agent => <AgentCard key={agent.id} agent={agent} pending={pending || readOnly}
        openModel={slotId => setPicker({ agentId: agent.id, slotId })}
        changeEffort={(effort, slot) => changeEffort(agent, effort, slot)} toggleFast={() => toggleFast(agent)} />)}
      <View style={styles.sessions}>
        <Section title="最近活跃会话" />
        <Card>
          {sessions.length === 0 && <Label tone="muted">暂无最近活跃会话。</Label>}
          {sessions.map((session, index) => {
            const running = session.activeState === 'running';
            return <View key={session.sessionId} testID={`overview-session-${index}`}
              style={[styles.session, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: p.border, paddingTop: 8 }]}>
              <View style={styles.row}>
                <View style={[styles.row, styles.sessionMain]}>
                  <View style={[styles.statusDot, { backgroundColor: running ? p.primary : p.muted }]} />
                  <View style={styles.sessionName}><Label weight="medium">{shortProjectPath(session.projectFolder) || '未命名项目'} · {session.agentName}</Label></View>
                </View>
                <Label size={12} weight="medium" tone={running && session.costComplete ? 'primary' : 'muted'}>{costLabel(completeCost(session))}</Label>
              </View>
              <Label size={12} tone="muted">{session.model || '模型未知'} · {running ? '进行中' : '空闲'} · {dateTimeLabel(session.updatedAt)}</Label>
            </View>;
          })}
        </Card>
      </View>
    </ScrollView>
    {!readOnly && picker && pickerAgent && (picker.slotId === undefined || pickerSlot) && <Sheet
      title={`切换 ${pickerAgent.name} ${pickerSlot?.label || '模型'}`}
      onClose={() => { if (!pending) setPicker(undefined); }}>
      <ModelChoices testID="overview-model" models={pickerAgent.availableModels} providers={snapshot.providers}
        selected={selectedModel} special={special} disabled={pending || !pickerAgent.installed} onSelect={model => { void setModel(model); }} />
      {pending && <ActivityIndicator accessibilityLabel="正在切换模型" color={p.primary} />}
    </Sheet>}
    {savingProfile && !readOnly && <Sheet title="保存当前配置" onClose={() => { if (!pending) setSavingProfile(false); }}>
      <Field label="预设名称" value={profileName} onChangeText={value => { setProfileName(value); setProfileError(''); }}
        placeholder="如：日常主力档" testID="overview-profile-name" />
      {!!profileError && <Label tone="danger">{profileError}</Label>}
      <Button label={pending ? '正在保存…' : '保存预设'} disabled={pending} onPress={() => { void saveProfile(); }} testID="overview-profile-submit" />
    </Sheet>}
  </>;
}

function ProfilePill({ label, selected, disabled, onPress, onDelete, testID }: {
  label: string; selected?: boolean; disabled: boolean; onPress: () => void; onDelete?: () => void; testID: string;
}) {
  const p = usePalette();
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
      <Label size={13} weight="medium" style={{ color: selected ? p.onPrimary : onDelete ? p.text : p.primary }}>{selected ? `✓ ${label}` : label}</Label>
    </View>
  </Pressable>;
}

function AgentCard({ agent, pending, openModel, changeEffort, toggleFast }: {
  agent: Agent; pending: boolean; openModel: (slotId?: string) => void;
  changeEffort: (effort: string, slot?: AgentModelSlot) => void; toggleFast: () => void;
}) {
  const p = usePalette();
  const { width, fontScale } = useWindowDimensions();
  const disabled = pending || !agent.installed;
  const fast = agent.serviceTier !== 'off';
  const hasFast = fast || agent.supportedServiceTiers.length > 0;
  const efforts = [...new Set(agent.supportedEfforts.filter(Boolean))];
  const inlineFast = width >= 360 && fontScale <= 1.2 && efforts.length <= 3;
  return <Card>
    <View style={[styles.row, styles.wrap]}>
      <Label size={16} weight="bold">{agent.name}</Label>
      <Chip label={!agent.installed ? '未安装' : agent.connected ? '网关接管中' : '未接管'} tone={agent.installed && agent.connected ? 'primary' : 'neutral'} />
    </View>
    <ChoiceRow label={agent.currentModel || 'Agent 原生默认'} disclosure disabled={disabled} onPress={() => openModel()}
      testID={`overview-model-${agent.id}`} accessibilityLabel={`${agent.name} 主模型：${agent.currentModel || 'Agent 原生默认'}`} />
    {(efforts.length > 0 || hasFast) && <View style={inlineFast ? styles.row : styles.controls}>
      {efforts.length > 0 && <View style={inlineFast ? styles.efforts : undefined}>
        <EffortControl values={efforts} selected={agent.effort} disabled={disabled}
          testID={`overview-effort-${agent.id}`} onChange={effort => changeEffort(effort)} />
      </View>}
      {hasFast && <Pressable accessibilityRole="switch" accessibilityLabel={`${agent.name} 加速档`}
        accessibilityState={{ checked: fast, disabled }} testID={`overview-fast-${agent.id}`} disabled={disabled} onPress={toggleFast}
        style={({ pressed }) => [styles.pillTarget, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}
      >
        <View style={[styles.pill, { borderColor: fast ? p.warning : p.border, backgroundColor: fast ? p.warningSoft : p.soft }]}>
          <Label size={13} weight="medium" tone={fast ? 'warning' : 'muted'}>⚡︎ {agent.serviceTier === 'ultrafast' ? 'Ultrafast' : 'Fast'}</Label>
        </View>
      </Pressable>}
    </View>}
    {agent.extraSlots.map(slot => <View key={slot.slotId} style={styles.slot}>
      <ChoiceRow label={`↳ ${slot.label}：${slotModelLabel(slot)}`} disclosure disabled={disabled} onPress={() => openModel(slot.slotId)}
        testID={`overview-model-${agent.id}-${slot.slotId}`} accessibilityLabel={`${agent.name} ${slot.label}：${slotModelLabel(slot)}`} />
      {slot.supportedEfforts.length > 0 && <EffortControl values={[...new Set(slot.supportedEfforts.filter(Boolean))]} selected={slot.effort}
        disabled={disabled} testID={`overview-effort-${agent.id}-${slot.slotId}`} onChange={effort => changeEffort(effort, slot)} />}
    </View>)}
    {agent.installed && agent.requiresRestart && <Label tone="warning" size={12}>修改后需在 Mac 上重启 Agent。</Label>}
  </Card>;
}

function EffortControl({ values, selected, disabled, onChange, testID }: {
  values: string[]; selected?: string; disabled: boolean; onChange: (value: string) => void; testID: string;
}) {
  const { fontScale } = useWindowDimensions();
  if (!values.length) return null;
  return <View testID={testID} pointerEvents={disabled ? 'none' : 'auto'} style={[styles.effort, disabled && styles.disabled]}>
    <Label tone="muted" size={12}>推理档位</Label>
    {values.length <= 3 && fontScale <= 1.2
      ? <Segmented values={values} selected={selected ?? ''} onChange={onChange} />
      : <View style={[styles.row, styles.wrap]}>{values.map(value => <Chip key={value} label={value} selected={value === selected}
        disabled={disabled} testID={`${testID}-${value}`} onPress={() => onChange(value)} />)}</View>}
  </View>;
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  page: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexWrap: 'wrap' },
  profileBar: { gap: 8, alignItems: 'center' },
  pillTarget: { minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center', alignSelf: 'flex-start' },
  pill: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, maxWidth: 260 },
  efforts: { flex: 1, minWidth: 0 },
  effort: { gap: 4 },
  controls: { gap: 4, alignItems: 'stretch' },
  slot: { gap: 4 },
  disabled: { opacity: 0.5 },
  sessions: { gap: 4 },
  session: { gap: 4 },
  sessionMain: { flex: 1, minWidth: 0 },
  sessionName: { flexShrink: 1 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
});
