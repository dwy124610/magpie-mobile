import type { ActionParams, MagpieStateSnapshot, RoutingRuleItem } from '@magpie-mobile/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, BackHandler, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { BrandBadge } from '../icons';
import type { ScreenProps } from '../screenProps';
import { Button, Card, Chip, Field, Label, Section, Segmented, Sheet, usePalette } from '../ui';
import { formatAccountIdentity, strategyMeta } from './accountDisplay';
import { ChoiceRow, knownModelProvider, ModelChoices } from './ScreenModelPicker';
import { useScreenAction } from './screenHelpers';

export type RoutingGroup = MagpieStateSnapshot['routingGroups'][number];
type Member = RoutingGroup['members'][number] & { localKey: number };
type GroupDraft = Pick<RoutingGroup, 'name' | 'strategy' | 'classifierModel' | 'intentSureThreshold' | 'rules'> & { members: Member[] };
type RuleDraft = Omit<RoutingRuleItem, 'minContextTokens'> & { context: string };
type Panel =
  | { kind: 'rule'; index?: number; rule: RuleDraft; choosingModel?: boolean; error?: string }
  | { kind: 'intent'; classifierModel?: string; threshold: string; choosingModel?: boolean; error?: string }
  | { kind: 'strategy' }
  | { kind: 'member'; index?: number }
  | { kind: 'account'; index: number };

const LIMIT = 100;
const IMAGE_CONDITIONS = ['不限', '有图片', '无图片'] as const;
const thresholdText = (value?: number) => value === undefined ? '' : String(Number((value * 100).toPrecision(15)));

function summarizeRule(rule: RoutingRuleItem, agentNames: ReadonlyMap<string, string>) {
  const conditions = [
    rule.intent ? `意图：${rule.intent}` : '',
    rule.minContextTokens !== undefined ? `上下文 ≥ ${rule.minContextTokens} Token` : '',
    rule.hasImage === undefined ? '' : rule.hasImage ? '有图片' : '无图片',
    rule.reasoning ? `推理档位：${rule.reasoning}` : '',
    rule.agentId ? `Agent：${agentNames.get(rule.agentId) ?? rule.agentId}` : '',
  ];
  return conditions.filter(Boolean).join(' · ') || '全部请求';
}

function move<T>(items: T[], index: number, offset: -1 | 1) {
  const destination = index + offset;
  const from = items[index];
  const to = items[destination];
  if (from === undefined || to === undefined) return items;
  const copy = [...items];
  copy[destination] = from;
  copy[index] = to;
  return copy;
}

function replace<T>(items: T[], index: number | undefined, item: T) {
  return index === undefined ? [...items, item] : items.map((existing, i) => i === index ? item : existing);
}

export function RoutingGroupEditor({ group, snapshot, run, onClose }: {
  group: RoutingGroup; snapshot: MagpieStateSnapshot; run: ScreenProps['run']; onClose: () => void;
}) {
  const p = usePalette();
  const { pending, execute } = useScreenAction(run);
  const [draft, setDraft] = useState<GroupDraft>(() => ({
    name: group.name, strategy: group.strategy, classifierModel: group.classifierModel,
    intentSureThreshold: group.intentSureThreshold,
    rules: group.rules,
    members: group.members.map((member, localKey) => ({ ...member, localKey })),
  }));
  const nextMemberKey = useRef(group.members.length);
  const [panel, setPanel] = useState<Panel>();
  const [error, setError] = useState('');
  const { models, providers, providerIds, agentNames } = useMemo(() => {
    const providerMap = new Map(snapshot.quotas.map(quota => [quota.providerId, quota.providerName]));
    for (const provider of snapshot.providers) providerMap.set(provider.providerId, provider.providerName);
    return {
      models: [...new Set(snapshot.agents.flatMap(agent => agent.availableModels))],
      providers: [...providerMap].map(([providerId, providerName]) => ({ providerId, providerName })),
      providerIds: [...providerMap.keys()],
      agentNames: new Map(snapshot.agents.map(agent => [agent.id, agent.name])),
    };
  }, [snapshot.agents, snapshot.providers, snapshot.quotas]);
  const strategies = [...new Set([group.strategy, ...group.availableStrategies].filter(Boolean))];

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!pending) onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose, pending]);

  function update(change: Partial<GroupDraft>) {
    setDraft(before => ({ ...before, ...change }));
    if (error) setError('');
  }

  function openRule(index?: number) {
    const rule = index === undefined ? undefined : draft.rules[index];
    const context = rule?.minContextTokens === undefined ? '' : String(rule.minContextTokens);
    setPanel({ kind: 'rule', index, rule: rule ? { ...rule, context } : {
      id: `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      enabled: true, targetModel: '', context,
    } });
  }

  function updateRule(change: Partial<RuleDraft>) {
    setPanel(before => before?.kind === 'rule' ? { ...before, error: undefined, rule: { ...before.rule, ...change } } : before);
  }

  function saveRule(current: Extract<Panel, { kind: 'rule' }>) {
    const { context, intent, reasoning, ...conditions } = current.rule;
    const input = context.trim();
    const minContextTokens = input ? Number(input) : undefined;
    let ruleError: string | undefined;
    if (!conditions.targetModel) ruleError = '请选择目标模型。';
    else if (minContextTokens !== undefined && (!/^\d+$/.test(input) || !Number.isSafeInteger(minContextTokens))) ruleError = '最小上下文 Token 必须是非负整数。';
    else if ((intent?.trim().length ?? 0) > 512 || (reasoning?.trim().length ?? 0) > 512) ruleError = '意图和推理档位不能超过 512 个字符。';
    if (ruleError) { setPanel({ ...current, error: ruleError }); return; }
    const rule: RoutingRuleItem = {
      ...conditions, intent: intent?.trim() || undefined, reasoning: reasoning?.trim() || undefined, minContextTokens,
    };
    update({ rules: replace(draft.rules, current.index, rule) });
    setPanel(undefined);
  }

  function chooseMember(target: string, index?: number) {
    const previous = index === undefined ? undefined : draft.members[index];
    if (previous?.target === target) { setPanel(undefined); return; }
    const vendor = knownModelProvider(target, providerIds);
    const canKeepPin = vendor !== undefined && previous !== undefined && vendor === knownModelProvider(previous.target, providerIds);
    const member: Member = previous ? {
      ...previous, target,
      pinnedAccountPin: canKeepPin ? previous.pinnedAccountPin : undefined,
      pinnedAccountLabel: canKeepPin ? previous.pinnedAccountLabel : undefined,
    } : { target, enabled: true, localKey: nextMemberKey.current++ };
    update({ members: replace(draft.members, index, member) });
    setPanel(undefined);
  }

  async function saveGroup() {
    const name = draft.name.trim();
    if (!name || (name !== group.name && name.length > 80)) { setError('请输入 1–80 个字符的路由组名称。'); return; }
    const params: ActionParams<'group.update'> = {
      groupId: group.id, name: name === group.name ? undefined : name, strategy: draft.strategy,
      classifierModel: draft.classifierModel, intentSureThreshold: draft.intentSureThreshold,
      rules: draft.rules,
      // The pin's display label and local row key are not accepted by the strict RPC schema.
      members: draft.members.map(({ target, pinnedAccountPin, enabled, weight }) => ({ target, pinnedAccountPin, enabled, weight })),
    };
    if (await execute('无法保存路由组', 'group.update', params)) onClose();
  }

  function deleteGroup() {
    Alert.alert('删除路由组？', `将移除「${group.name}」及其分流规则。`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: async () => {
        if (await execute('无法删除路由组', 'group.delete', { groupId: group.id })) onClose();
      } },
    ]);
  }

  function closePanel() {
    if ((panel?.kind === 'rule' || panel?.kind === 'intent') && panel.choosingModel) setPanel({ ...panel, choosingModel: false });
    else setPanel(undefined);
  }

  function renderPanel() {
    if (panel?.kind === 'rule') {
      const { index, rule } = panel;
      if (panel.choosingModel) return <Sheet title="选择规则目标模型" onClose={closePanel}>
        <ModelChoices models={models} providers={providers} selected={rule.targetModel} testID="routing-rule-model"
          onSelect={targetModel => setPanel({ ...panel, choosingModel: false, error: undefined, rule: { ...rule, targetModel } })} />
      </Sheet>;
      const image = rule.hasImage === undefined ? '不限' : rule.hasImage ? '有图片' : '无图片';
      return <Sheet title={index === undefined ? '添加条件分流规则' : '编辑条件分流规则'} onClose={closePanel}>
        <ChoiceRow label={rule.targetModel || '选择目标模型'} disclosure testID="routing-rule-select-model" onPress={() => setPanel({ ...panel, choosingModel: true })} />
        <Label size={12} tone="muted">填写的条件须同时满足；留空则不限制该项。</Label>
        <Field label="自然语言意图（可选）" value={rule.intent ?? ''} onChangeText={intent => updateRule({ intent })}
          placeholder="例如：编写或修复测试" multiline testID="routing-rule-intent" />
        <Field label="最小上下文 Token（可选）" value={rule.context} onChangeText={context => updateRule({ context })}
          keyboardType="number-pad" placeholder="例如：120000" testID="routing-rule-context" />
        <View style={styles.stack} testID="routing-rule-image">
          <Label size={13} weight="medium">图片条件</Label>
          <Segmented values={IMAGE_CONDITIONS} selected={image} onChange={value => updateRule({ hasImage: value === '不限' ? undefined : value === '有图片' })} />
        </View>
        <Field label="推理档位（可选）" value={rule.reasoning ?? ''} onChangeText={reasoning => updateRule({ reasoning })}
          placeholder="例如：high" testID="routing-rule-effort" />
        <View style={styles.stack}>
          <Label size={13} weight="medium">Agent（可选）</Label>
          <View style={styles.wrap}>
            <Chip label="不限" selected={rule.agentId === undefined} testID="routing-rule-agent-any" onPress={() => updateRule({ agentId: undefined })} />
            {rule.agentId && !agentNames.has(rule.agentId) && <Chip label={rule.agentId} selected />}
            {snapshot.agents.map(agent => <Chip key={agent.id} label={agent.name} selected={rule.agentId === agent.id}
              testID={`routing-rule-agent-${agent.id}`} onPress={() => updateRule({ agentId: agent.id })} />)}
          </View>
        </View>
        <View style={styles.rowBetween}>
          <Label weight="medium">启用规则</Label>
          <Switch accessibilityLabel="启用规则" value={rule.enabled} onValueChange={enabled => updateRule({ enabled })}
            trackColor={{ false: p.track, true: p.primary }} testID="routing-rule-enabled" />
        </View>
        {!!panel.error && <Label tone="danger">{panel.error}</Label>}
        <Button label="应用规则" onPress={() => saveRule(panel)} testID="routing-rule-submit" />
        {index !== undefined && <Button label="移除该规则" variant="danger" testID="routing-rule-remove" onPress={() => {
          update({ rules: draft.rules.filter((_, i) => i !== index) }); setPanel(undefined);
        }} />}
      </Sheet>;
    }
    if (panel?.kind === 'strategy') return <Sheet title="选择兜底策略" onClose={closePanel}>
      {strategies.map((strategy, index) => {
        const meta = strategyMeta(strategy);
        return <ChoiceRow key={strategy} icon="sliders" label={meta.title} caption={meta.description} selected={draft.strategy === strategy}
          testID={`routing-strategy-${index}`} onPress={() => { update({ strategy }); setPanel(undefined); }} />;
      })}
    </Sheet>;
    if (panel?.kind === 'intent') {
      if (panel.choosingModel) return <Sheet title="选择意图分类器" onClose={closePanel}>
        <ModelChoices models={models} providers={providers} selected={panel.classifierModel ?? ''} special={{ model: '', label: '使用默认分类器' }}
          testID="routing-classifier" onSelect={model => setPanel({ ...panel, classifierModel: model || undefined, choosingModel: false })} />
      </Sheet>;
      const settings = panel;
      function applyIntent() {
        const input = settings.threshold.trim().replace(',', '.');
        const unchanged = input === thresholdText(draft.intentSureThreshold);
        const percent = Number(input);
        if (!unchanged && input && (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input) || percent > 100)) {
          setPanel({ ...settings, error: '意图把握度阈值必须在 0% 至 100% 之间。' }); return;
        }
        update({ classifierModel: settings.classifierModel, intentSureThreshold: unchanged ? draft.intentSureThreshold : input ? percent / 100 : undefined });
        setPanel(undefined);
      }
      return <Sheet title="意图分流设置" onClose={closePanel}>
        <ChoiceRow label={`分类器：${panel.classifierModel || '默认'}`} disclosure testID="routing-select-classifier"
          onPress={() => setPanel({ ...panel, choosingModel: true })} />
        <Field label="意图把握度阈值（%）" value={panel.threshold} onChangeText={threshold => setPanel({ ...panel, threshold, error: undefined })}
          keyboardType="decimal-pad" placeholder="默认（由 Mac 决定）" testID="routing-group-threshold" />
        {!!panel.error && <Label tone="danger">{panel.error}</Label>}
        <Button label="应用设置" onPress={applyIntent} testID="routing-intent-submit" />
      </Sheet>;
    }
    if (panel?.kind === 'member') return <Sheet title={panel.index === undefined ? '添加兜底成员' : '选择成员模型'} onClose={closePanel}>
      <ModelChoices models={models} providers={providers} selected={panel.index === undefined ? undefined : draft.members[panel.index]?.target}
        testID="routing-member-model" onSelect={model => chooseMember(model, panel.index)} />
    </Sheet>;
    if (panel?.kind === 'account') {
      const { index } = panel;
      const member = draft.members[index];
      if (!member) return null;
      const provider = knownModelProvider(member.target, providerIds);
      const quotas = provider ? snapshot.quotas.filter(quota => quota.providerId === provider) : [];
      const selectPin = (accountPin?: string, displayLabel?: string) => {
        update({ members: replace(draft.members, index, { ...member, pinnedAccountPin: accountPin, pinnedAccountLabel: displayLabel }) });
        setPanel(undefined);
      };
      return <Sheet title="选择成员账号" onClose={closePanel}>
        <Label tone="muted" size={12}>{member.target} · 仅可绑定同一供应商账号</Label>
        <ChoiceRow label="任意可用账号" selected={!member.pinnedAccountPin} onPress={() => selectPin()} testID="routing-account-any" />
        {quotas.length === 0 && <Label size={13} tone="muted">此模型没有可绑定的同供应商账号。</Label>}
        {quotas.map((quota, i) => {
          const idInfo = formatAccountIdentity(quota);
          const statusCaption = !quota.enabled ? '已停用' : quota.signInStatus === 'expired' ? '登录已过期' : idInfo.planBadge;
          const caption = [idInfo.secondary, statusCaption].filter(Boolean).join(' · ') || idInfo.kindLabel;
          return <ChoiceRow key={quota.accountPin}
            leading={<BrandBadge id={quota.accountPin} kind={quota.kind === 'key' ? 'key' : 'account'} size={28} />}
            label={idInfo.primary} selected={quota.accountPin === member.pinnedAccountPin}
            disabled={!quota.enabled || quota.signInStatus === 'expired'}
            caption={caption}
            testID={`routing-account-${i}`} onPress={() => selectPin(quota.accountPin, idInfo.secondary ? `${idInfo.primary} (${idInfo.secondary})` : idInfo.primary)} />;
        })}
      </Sheet>;
    }
    return null;
  }

  return <View style={styles.screen}>
    <View style={styles.header}>
      <View style={styles.back}><Button label="‹ 路由状态" variant="ghost" testID="routing-group-back" disabled={pending} onPress={onClose} /></View>
      <Section title="编辑路由组" action={<Button label={pending ? '正在同步…' : '保存'} disabled={pending}
        testID="routing-group-save" onPress={() => { void saveGroup(); }} />} />
      {!!error && <Label tone="danger">{error}</Label>}
    </View>
    <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" style={styles.screen} contentContainerStyle={styles.form}>
      <Field label="路由组名称" value={draft.name} onChangeText={name => update({ name })} testID="routing-group-name" />
      <Section title="条件分流规则（按序匹配）" />
      {draft.rules.map((rule, index) => <Card key={rule.id}>
        <ChoiceRow label={`${summarizeRule(rule, agentNames)} → ${rule.targetModel}`} caption={`优先级 #${index + 1} · ${rule.enabled ? '已启用' : '已停用'}`}
          disclosure disabled={pending} testID={`routing-rule-edit-${index}`} onPress={() => openRule(index)} />
        {draft.rules.length > 1 && <OrderButtons index={index} count={draft.rules.length} disabled={pending} testID={`routing-rule-${index}`}
          onMove={offset => update({ rules: move(draft.rules, index, offset) })} />}
      </Card>)}
      <Button label="+ 添加条件分流规则" variant="secondary" disabled={pending || draft.rules.length >= LIMIT} testID="routing-add-rule" onPress={() => openRule()} />
      <Section title="兜底轮询池" icon="layers" />
      <ChoiceRow icon="sliders" label={`策略：${strategyMeta(draft.strategy).title}`} caption={strategyMeta(draft.strategy).description} disclosure disabled={pending} testID="routing-group-strategy" onPress={() => setPanel({ kind: 'strategy' })} />
      <ChoiceRow icon="sparkles" label="意图分流设置" caption={`分类器：${draft.classifierModel || '默认'} · 把握度阈值：${draft.intentSureThreshold === undefined ? '默认' : `${thresholdText(draft.intentSureThreshold)}%`}`}
        disclosure disabled={pending} testID="routing-group-intent" onPress={() => setPanel({
          kind: 'intent', classifierModel: draft.classifierModel, threshold: thresholdText(draft.intentSureThreshold),
        })} />
      {draft.members.map((member, index) => {
        const matchedQuota = member.pinnedAccountPin ? snapshot.quotas.find(quota => quota.accountPin === member.pinnedAccountPin) : undefined;
        const pinLabel = member.pinnedAccountPin && (matchedQuota
          ? (() => { const info = formatAccountIdentity(matchedQuota); return info.secondary ? `${info.primary} (${info.secondary})` : info.primary; })()
          : formatAccountIdentity({ displayLabel: member.pinnedAccountLabel ?? '', accountPin: member.pinnedAccountPin }).primary);
        return <Card key={member.localKey}>
          <ChoiceRow icon="cpu" label={`${index + 1}. ${member.target}`} caption={member.enabled ? undefined : '已停用'} disclosure disabled={pending}
            testID={`routing-member-edit-${index}`} onPress={() => setPanel({ kind: 'member', index })} />
          <ChoiceRow icon="user" label={pinLabel ? `固定账号：${pinLabel}` : '任意可用账号'} selected={!!pinLabel} disclosure disabled={pending}
            testID={`routing-member-account-${index}`} onPress={() => setPanel({ kind: 'account', index })} />
          <OrderButtons index={index} count={draft.members.length} disabled={pending} testID={`routing-member-${index}`}
            onMove={offset => update({ members: move(draft.members, index, offset) })}
            onRemove={() => update({ members: draft.members.filter((_, i) => i !== index) })} />
        </Card>;
      })}
      <Button label="+ 添加成员" variant="secondary" disabled={pending || draft.members.length >= LIMIT} testID="routing-add-member" onPress={() => setPanel({ kind: 'member' })} />
      <View style={styles.delete}>
        <Button label="删除该路由组" variant="danger" disabled={pending} testID="routing-group-delete" onPress={deleteGroup} />
      </View>
    </ScrollView>
    {renderPanel()}
  </View>;
}

function OrderButtons({ index, count, disabled, testID, onMove, onRemove }: {
  index: number; count: number; disabled: boolean; testID: string;
  onMove: (offset: -1 | 1) => void; onRemove?: () => void;
}) {
  return <View style={styles.wrap}>
    {count > 1 && <>
      <Button label="↑ 上移" variant="ghost" disabled={disabled || index === 0} testID={`${testID}-up`} onPress={() => onMove(-1)} />
      <Button label="↓ 下移" variant="ghost" disabled={disabled || index === count - 1} testID={`${testID}-down`} onPress={() => onMove(1)} />
    </>}
    {onRemove && <Button label="移除成员" variant="ghost" disabled={disabled} testID={`${testID}-remove`} onPress={onRemove} />}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 8, gap: 4 },
  back: { alignSelf: 'flex-start' },
  form: { width: '100%', alignSelf: 'center', maxWidth: 640, paddingHorizontal: 16, paddingBottom: 24, gap: 8 },
  stack: { gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  delete: { marginTop: 12 },
});
