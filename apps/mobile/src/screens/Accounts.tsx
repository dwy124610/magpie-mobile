import type { MagpieStateSnapshot } from '@magpie-mobile/protocol';
import { type ComponentProps, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { EmptyIllustration, LatencySignal, ProportionBar, RingGauge } from '../charts';
import { BrandBadge, Icon } from '../icons';
import { AnimatedChevron, CollapsibleSection, StaggeredItem, animateExpand, useReduceMotion } from '../motion';
import type { ScreenProps } from '../screenProps';
import { BadgePill, Button, Card, Chip, Field, Label, Section, Sheet, usePalette } from '../ui';
import { formatAccountIdentity, strategyMeta } from './accountDisplay';
import { ChoiceRow } from './ScreenModelPicker';
import { AccountModelsSheet } from './AccountModelsSheet';
import { buildProviderGroups, computeWeightShares, filterProviderGroups, seatStatusForAccount, summarizePool } from './poolHelpers';
import type { PoolAccount, PoolFilter, PoolProvider, PoolSeat } from './poolHelpers';
import { quotaTone } from '@magpie-mobile/protocol';
import { useScreenAction } from './screenHelpers';

type Preset = MagpieStateSnapshot['providerPresets'][number];
type Execute = ReturnType<typeof useScreenAction>['execute'];
type Dialog = { kind: 'strategy'; providerId: string } | { kind: 'rename' | 'weight'; accountPin: string } |
  { kind: 'models'; providerId: string; name: string; accountPin?: string } | { kind: 'add' };
type ProbeResult = { latencyMs: number } | { failure: string };

function AndroidPoolItem({ children, style }: ComponentProps<typeof StaggeredItem>) {
  // The provider panel already animates all its rows together on Android.
  return style ? <View style={style}>{children}</View> : <>{children}</>;
}
const PoolItem = Platform.OS === 'android' ? AndroidPoolItem : StaggeredItem;

const POOL_FILTERS: ReadonlyArray<{ key: PoolFilter; label: string; icon: 'layers' | 'alert' | 'mail' | 'key' }> = [
  { key: 'all', label: '全部', icon: 'layers' },
  { key: 'issues', label: '需关注', icon: 'alert' },
  { key: 'account', label: '订阅号', icon: 'mail' },
  { key: 'key', label: 'API Key', icon: 'key' },
];

function poolStrategies(provider: PoolProvider) {
  return [...new Set(provider.availablePoolStrategies.filter(Boolean))];
}

function AccountSwitch({ label, testID, disabled, value, onChange }: {
  label: string; testID: string; disabled: boolean; value: boolean; onChange: (value: boolean) => void;
}) {
  const p = usePalette();
  return <View style={styles.switchTarget}>
    <Switch accessibilityLabel={label} testID={testID} disabled={disabled} value={value} onValueChange={onChange}
      trackColor={{ false: p.track, true: p.success }} ios_backgroundColor={p.track}
      thumbColor={value ? p.surface : p.muted} hitSlop={8} />
  </View>;
}

function AccountRow({ account, seat, weightMode, expanded, onToggleExpand, probe, probing, pending, readOnly, canUpdate, testID, onRename, onWeight, onTest, onEnable, onModels }: {
  account: PoolAccount; seat?: PoolSeat; weightMode: boolean; expanded: boolean; onToggleExpand: () => void;
  probe?: ProbeResult; probing: boolean; pending: boolean; readOnly: boolean; canUpdate: boolean; testID: string;
  onRename: () => void; onWeight: () => void; onTest: () => void; onEnable: (enabled: boolean) => void;
  onModels?: () => void;
}) {
  const p = usePalette();
  const identity = formatAccountIdentity(account);
  const firstWindow = account.windows.find(w => w.usedPercent !== undefined && !w.aside) ?? account.windows.find(w => w.usedPercent !== undefined);
  const winTone = firstWindow?.usedPercent !== undefined ? quotaTone(firstWindow.usedPercent) : undefined;
  const seatWarning = !!seat && seat.highConcurrency;
  const statusColor = !account.enabled ? p.muted : account.signInStatus === 'expired' ? p.danger : seatWarning ? p.warning : p.success;

  return <View renderToHardwareTextureAndroid={!expanded} style={[styles.account, { borderColor: p.border }]}>
    <View style={styles.accountRowMain}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        testID={`accounts-row-toggle-${testID}`} onPress={onToggleExpand}
        style={({ pressed }) => [styles.accountClickable, { opacity: pressed ? 0.76 : 1 }]}>
        <View style={styles.avatarWrap}>
          <BrandBadge id={account.accountPin} kind={account.kind === 'key' ? 'key' : 'account'} size={34} />
          <View style={[styles.statusMiniDot, { backgroundColor: statusColor, borderColor: p.surface }]} />
        </View>
        <View style={styles.copy}>
          <Label weight="bold" size={14.5} numberOfLines={1}>{identity.primary}</Label>
          <View style={[styles.inlineRow, styles.wrap]}>
            {!!identity.planBadge && <BadgePill label={identity.planBadge} tone="primary" />}
            {weightMode && <BadgePill icon="scale" label={`权重 ${account.weight ?? 1}`} tone="primary" />}
            {account.signInStatus === 'expired' && <BadgePill icon="alert" label="登录失效" tone="danger" />}
            {seat && <BadgePill icon={seat.state === 'resting' ? 'clock' : 'activity'}
              label={seat.state === 'resting' ? '冷却中' : seat.highConcurrency ? `高并发 · ${seat.busyRequests} 个请求` : '运行中'} tone={seatWarning ? 'warning' : 'neutral'} />}
            {firstWindow && firstWindow.usedPercent !== undefined && winTone && (
              <BadgePill label={`${firstWindow.name} ${Math.round(firstWindow.usedPercent)}%`} tone={winTone} />
            )}
          </View>
        </View>
      </Pressable>

      <View style={styles.accountRight}>
        {!probing && probe && (
          <View accessibilityLiveRegion="polite" testID={`accounts-latency-${testID}`}>
            {'latencyMs' in probe ? <LatencySignal ms={probe.latencyMs} compact />
              : <BadgePill icon="alert" label="失败" tone="danger" />}
          </View>
        )}
        {readOnly || !canUpdate ? <BadgePill label={account.enabled ? '已启用' : '已停用'} tone={account.enabled ? 'success' : 'neutral'} /> : (
          <AccountSwitch testID={`accounts-enabled-${testID}`} label={`${identity.primary}，启用账号`}
            disabled={pending || !canUpdate} value={account.enabled} onChange={onEnable} />
        )}
        <Pressable accessibilityRole="button" accessibilityLabel={`展开 ${identity.primary} 操作`} onPress={onToggleExpand}
          style={styles.miniChevronBtn}>
          <AnimatedChevron expanded={expanded} size={15} color={p.muted} />
        </Pressable>
      </View>
    </View>

    <CollapsibleSection expanded={expanded} style={[styles.accountDrawer, { backgroundColor: p.soft, borderColor: p.border }]}>
      {!readOnly && (
        <View style={styles.drawerActions}>
          {canUpdate && <Chip icon="pen" label="改备注" onPress={onRename} disabled={pending} testID={`accounts-rename-${testID}`} />}
          <Chip icon="activity" label={probing ? '测速中…' : '连通测速'} onPress={onTest} disabled={pending} testID={`accounts-test-${testID}`} />
          {weightMode && canUpdate && <Chip icon="scale" label={`权重：${account.weight ?? '未设置'}`} tone="primary"
            disabled={pending} onPress={onWeight} testID={`accounts-weight-${testID}`} />}
        </View>
      )}
      {onModels && <ChoiceRow icon="sliders" label="可用模型" caption="编辑此账号的模型范围" disclosure disabled={pending}
        testID={`accounts-models-account-${testID}`} onPress={onModels} />}
      {!!identity.secondary && (
        <Label size={12} tone="muted" numberOfLines={1}>{identity.kindLabel} · {identity.secondary}</Label>
      )}
      {!probing && probe && 'failure' in probe && (
        <Label size={12.5} tone="danger">{probe.failure}</Label>
      )}
      {account.windows.length > 0 && (
        <View style={styles.drawerQuotas}>
          {account.windows.slice(0, 3).map((w, idx) => (
            <View key={`${w.name}-${idx}`} style={styles.drawerQuotaRow}>
              <Label size={12} tone="muted">{w.name || '额度'}</Label>
              <Label size={12} weight="medium" tone={w.usedPercent !== undefined ? quotaTone(w.usedPercent) : 'muted'}>
                {w.usedPercent !== undefined ? `${Math.round(w.usedPercent)}% 已用` : w.displayText || '—'}
              </Label>
            </View>
          ))}
        </View>
      )}
      {seat && (
        <Label size={12} tone={seatWarning ? 'warning' : 'muted'}>
          席位状态：{seat.state === 'resting' ? '冷却中' : seat.highConcurrency ? `高并发 · ${seat.busyRequests} 个请求` : '运行中'}{seatWarning && seat.reason ? `（${seat.reason}）` : ''}
        </Label>
      )}
    </CollapsibleSection>
  </View>;
}

function ProviderPolicies({ provider, index, pending, execute }: { provider: PoolProvider; index: number; pending: boolean; execute: Execute }) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const [open, setOpen] = useState(false);
  const activeLabels = [provider.limitRestOff ? '429 不冷却' : '', provider.restCapOff ? '5xx 不冷却' : ''].filter(Boolean);

  return <View style={[styles.policiesWrap, { borderColor: p.border }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
      testID={`accounts-policies-toggle-${index}`}
      onPress={() => { animateExpand(reduced); setOpen(v => !v); }}
      style={({ pressed }) => [styles.policyToggle, { backgroundColor: p.soft, opacity: pressed ? 0.75 : 1 }]}>
      <View style={styles.inlineRow}>
        <Icon name="shield" size={14} color={activeLabels.length ? p.warning : p.muted} />
        <Label size={13.5} weight="medium">限流与容错策略</Label>
        {activeLabels.length > 0 && <BadgePill label={activeLabels.join(' · ')} tone="warning" />}
      </View>
      <AnimatedChevron expanded={open} size={15} color={p.muted} />
    </Pressable>

    <CollapsibleSection expanded={open} style={styles.policiesBody}>
      <View style={styles.row}>
        <Label size={13.5} weight="medium" style={styles.copy}>429 限流立即重试（不冷却）</Label>
        <AccountSwitch label={`${provider.providerName}，遇 429 限流立即重试`} testID={`accounts-limit-rest-off-${index}`}
          disabled={pending} value={provider.limitRestOff} onChange={limitRestOff => void execute('更新 429 限流策略失败', 'provider.setPoolAndPolicy', {
            providerId: provider.providerId, limitRestOff,
          })} />
      </View>
      <View style={[styles.row, styles.policyDivider, { borderColor: p.border }]}>
        <Label size={13.5} weight="medium" style={styles.copy}>5xx 异常不冷却</Label>
        <AccountSwitch label={`${provider.providerName}，遇 5xx 不冷却`} testID={`accounts-rest-cap-off-${index}`}
          disabled={pending} value={provider.restCapOff} onChange={restCapOff => void execute('更新 5xx 容错策略失败', 'provider.setPoolAndPolicy', {
            providerId: provider.providerId, restCapOff,
          })} />
      </View>
    </CollapsibleSection>
  </View>;
}

function StrategySheet({ provider, pending, execute, onClose }: { provider: PoolProvider; pending: boolean; execute: Execute; onClose: () => void }) {
  const strategies = poolStrategies(provider);
  return <Sheet title="选择号池调度策略" onClose={onClose}>
    <View style={styles.inlineRow}>
      <BrandBadge id={provider.providerId} label={provider.providerName} size={28} />
      <Label weight="bold" size={15}>{provider.providerName}</Label>
    </View>
    {strategies.map((strategy, index) => {
      const meta = strategyMeta(strategy);
      return <ChoiceRow key={strategy} icon="sliders" label={meta.title}
        caption={meta.description}
        selected={strategy === provider.poolStrategy} onPress={() => {
          if (strategy === provider.poolStrategy) { onClose(); return; }
          void execute('更新池策略失败', 'provider.setPoolAndPolicy', { providerId: provider.providerId, poolStrategy: strategy })
            .then(result => { if (result) onClose(); });
        }} disabled={pending} testID={`accounts-strategy-option-${index}`} />;
    })}
  </Sheet>;
}

function EditAccountSheet({ kind, account, pending, execute, onClose }: {
  kind: 'rename' | 'weight'; account: PoolAccount; pending: boolean; execute: Execute; onClose: () => void;
}) {
  const identity = formatAccountIdentity(account);
  const [draft, setDraft] = useState(kind === 'rename' ? identity.renameInitialDraft : String(account.weight ?? ''));
  const [error, setError] = useState('');
  async function save() {
    const value = draft.trim();
    if (kind === 'rename') {
      if (value.length > 80) { setError('备注名最多 80 个字符。'); return; }
      const result = await execute('修改备注名失败', 'account.update', { accountPin: account.accountPin, alias: value });
      if (result) onClose();
    } else {
      const weight = Number(value.replace(',', '.'));
      if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value) || !Number.isFinite(weight)) {
        setError('请输入大于或等于 0 的数字。'); return;
      }
      const result = await execute('修改账号权重失败', 'provider.setPoolAndPolicy', {
        providerId: account.providerId, accountWeights: { [account.accountPin]: weight },
      });
      if (result) onClose();
    }
  }
  return <Sheet title={kind === 'rename' ? '修改账号备注名' : '调整账号权重'} onClose={onClose}>
    <View style={styles.inlineRow}>
      <BrandBadge id={account.accountPin} kind={account.kind === 'key' ? 'key' : 'account'} size={30} />
      <View style={styles.copy}>
        <Label weight="bold">{identity.primary}</Label>
        {!!account.accountHint && <Label size={12} tone="muted">账号标识：{account.accountHint}</Label>}
      </View>
    </View>
    <Field label={kind === 'rename' ? '自定义备注名' : '流量权重'} value={draft} onChangeText={text => { setDraft(text); setError(''); }}
      keyboardType={kind === 'weight' ? 'decimal-pad' : undefined} testID={`accounts-${kind}-value`}
      placeholder={kind === 'rename' ? '如：公司主力号（留空则显示原账号标识）' : '例如 2'} />
    {error ? <View accessibilityLiveRegion="polite"><Label tone="danger" size={13}>{error}</Label></View> : null}
    <Button icon="check" label={pending ? '保存中…' : '保存'} disabled={pending} testID={`accounts-${kind}-save`} onPress={() => void save()} />
  </Sheet>;
}

function AddProviderSheet({ presets, run, onClose }: { presets: Preset[]; run: ScreenProps['run']; onClose: () => void }) {
  const p = usePalette();
  const [preset, setPreset] = useState<Preset>();
  const [apiKey, setApiKey] = useState('');
  const [alias, setAlias] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const locked = useRef(false);

  function close() { setApiKey(''); onClose(); }
  function back() { setApiKey(''); setAlias(''); setError(''); setPreset(undefined); }
  async function submit() {
    if (locked.current || !preset || preset.authKind !== 'api_key') return;
    const key = apiKey.trim();
    const displayAlias = alias.trim();
    // Keep the credential in this sheet and clear the input before sending it to the Mac.
    setApiKey('');
    if (!key || key.length > 4096) { setError('请输入有效的 API Key（最多 4096 个字符）。'); return; }
    if (displayAlias.length > 80) { setError('备注名最多 80 个字符。'); return; }
    locked.current = true;
    setSubmitting(true);
    setError('');
    try {
      const result = await run('provider.addApiKey', { presetId: preset.id, apiKey: key, alias: displayAlias || undefined });
      if (result.ok === false || (result.ok !== true && result.errorText)) throw new Error('Provider not added');
      close();
    } catch {
      // A host/vendor error may contain the submitted credential; never display the raw error.
      setError('未能确认添加结果。请检查 Mac 上是否已添加该供应商，再核对 API Key 后重试。');
    } finally {
      locked.current = false;
      setSubmitting(false);
    }
  }

  return <Sheet title="添加供应商" onClose={close}>
    {!preset ? <>
      {!presets.length && <Label tone="muted">当前 Mac 暂无可添加的供应商。</Label>}
      {presets.map((item, index) => <ChoiceRow key={item.id}
        leading={<BrandBadge id={item.id} label={item.name} size={30} />}
        label={item.name}
        caption={item.authKind === 'api_key' ? '使用 API Key 接入' : '需在 Mac 浏览器授权登录'}
        disclosure testID={`accounts-add-preset-${index}`} onPress={() => setPreset(item)} />)}
    </> : <>
      <View style={styles.inlineRow}>
        <BrandBadge id={preset.id} label={preset.name} size={32} />
        <Label size={16} weight="bold">{preset.name}</Label>
      </View>
      {preset.authKind === 'browser_oauth_mac_only' ? <>
        <Label tone="muted">此供应商需要浏览器授权。请在当前绑定的 Mac 上打开 Magpie，前往「供应商」添加并完成登录。授权后，新账号会同步到此处。</Label>
        <Button label="返回选择" variant="secondary" testID="accounts-add-back" onPress={back} />
      </> : <>
        {!submitting && <>
          <View style={styles.secretField}>
            <Label size={13} weight="medium">API Key</Label>
            <TextInput accessibilityLabel="API Key" testID="accounts-add-key" value={apiKey} secureTextEntry
              autoCorrect={false} autoCapitalize="none" spellCheck={false} autoComplete="off" textContentType="none"
              importantForAutofill="no" placeholder="粘贴供应商的 API Key" placeholderTextColor={p.muted}
              onChangeText={text => { setApiKey(text); setError(''); }}
              style={[styles.secretInput, { color: p.text, backgroundColor: p.soft, borderColor: p.border }]} />
          </View>
          <Field label="备注名（选填）" value={alias} onChangeText={setAlias} placeholder="如：生产环境 Key" testID="accounts-add-alias" />
        </>}
        {error ? <View accessibilityLiveRegion="polite"><Label tone="danger" size={13}>{error}</Label></View> : null}
        <Button icon="check" label={submitting ? '添加中…' : '确认添加'} disabled={submitting || !apiKey.trim()}
          testID="accounts-add-submit" onPress={() => void submit()} />
        <Button label="返回选择" variant="secondary" disabled={submitting} testID="accounts-add-back" onPress={back} />
      </>}
    </>}
  </Sheet>;
}

function AccountsScreen({ snapshot, run }: Pick<ScreenProps, 'snapshot' | 'run'>) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const [dialog, setDialog] = useState<Dialog>();
  const [filter, setFilter] = useState<PoolFilter>('all');
  const [probing, setProbing] = useState<string>();
  const [probes, setProbes] = useState<ReadonlyMap<string, ProbeResult>>(() => new Map());
  const { pending, execute } = useScreenAction(run);
  const { allowedProvider } = snapshot;
  const canUpdate = !allowedProvider && snapshot.canUpdateAccounts !== false;
  const canEditModels = canUpdate && snapshot.providerModelEditing === true;

  const allGroups = useMemo(() => buildProviderGroups(snapshot.providers, snapshot.quotas), [snapshot.providers, snapshot.quotas]);
  const visibleGroups = useMemo(() => filterProviderGroups(allGroups, filter, snapshot.seatHealth, snapshot.inspectionFailures), [allGroups, filter, snapshot.seatHealth, snapshot.inspectionFailures]);
  const summary = useMemo(() => summarizePool(snapshot.providers, snapshot.quotas, snapshot.seatHealth, snapshot.inspectionFailures), [snapshot.providers, snapshot.quotas, snapshot.seatHealth, snapshot.inspectionFailures]);

  const [expandedProviders, setExpandedProviders] = useState<ReadonlySet<string>>(() => {
    const initial = new Set<string>();
    if (allGroups.length > 0 && allGroups.length <= 2) initial.add(allGroups[0]![0]);
    return initial;
  });
  const [expandedAccounts, setExpandedAccounts] = useState<ReadonlySet<string>>(() => new Set());

  const allExpanded = visibleGroups.length > 0 && visibleGroups.every(([id]) => expandedProviders.has(id));
  const selectedProvider = dialog?.kind === 'strategy' ? snapshot.providers.find(provider => provider.providerId === dialog.providerId) : undefined;
  const selectedAccount = dialog?.kind === 'rename' || dialog?.kind === 'weight'
    ? snapshot.quotas.find(account => account.accountPin === dialog.accountPin) : undefined;
  const close = () => setDialog(current => current === dialog ? undefined : current);
  const closeWhenIdle = () => { if (!pending) close(); };

  function toggleProvider(providerId: string) {
    animateExpand(reduced);
    setExpandedProviders(current => {
      const next = new Set(current);
      if (next.has(providerId)) next.delete(providerId);
      else next.add(providerId);
      return next;
    });
  }

  function toggleAllProviders() {
    animateExpand(reduced);
    setExpandedProviders(current => {
      const next = new Set(current);
      if (allExpanded) {
        for (const [id] of visibleGroups) next.delete(id);
      } else {
        for (const [id] of visibleGroups) next.add(id);
      }
      return next;
    });
  }

  function toggleAccount(accountPin: string) {
    animateExpand(reduced);
    setExpandedAccounts(current => {
      const next = new Set(current);
      if (next.has(accountPin)) next.delete(accountPin);
      else next.add(accountPin);
      return next;
    });
  }

  async function measure(accountPin: string) {
    setProbing(accountPin);
    const result = await execute('测速失败', 'account.test', { accountPin });
    const probe: ProbeResult = result?.latencyMs !== undefined ? { latencyMs: result.latencyMs }
      : { failure: result ? 'Mac 未返回延迟，请重新测速。' : '测速失败' };
    setProbes(current => new Map(current).set(accountPin, probe));
    setProbing(undefined);
  }

  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <View style={styles.headerRow}>
      <View style={styles.headerLeft} accessible accessibilityRole="header">
        <View style={[styles.headerBadge, { backgroundColor: p.primarySoft }]}>
          <Icon name="layers" size={18} color={p.primary} />
        </View>
        <Label size={21} weight="bold">号池管理</Label>
      </View>
      {canUpdate && <Chip icon="plus" label="添加供应商" tone="primary" disabled={pending} onPress={() => setDialog({ kind: 'add' })} testID="accounts-add" />}
    </View>

    {!canUpdate && (
      <Card style={{ backgroundColor: p.soft }}>
        <View style={styles.inlineRow}>
          <Icon name="shield" size={15} color={p.muted} />
          <Label tone="muted" size={12} style={{ flex: 1 }}>
            {allowedProvider
              ? '当前 Mac 的供应商白名单限制了号池设置的编辑。'
              : '要编辑账号和号池，请为配对 Mac 的移动桥接配置仅本机管理网关键。'}
          </Label>
        </View>
      </Card>
    )}

    {summary.accountCount > 0 && (
      <Card style={styles.overviewCard}>
        <View style={styles.overviewRow}>
          <RingGauge percent={summary.activeRate} size={52} strokeWidth={5}
            color={summary.issueCount > 0 ? p.warning : p.success}
            label={`${Math.round(summary.activeRate)}%`} />
          <View style={styles.overviewCopy}>
            <View style={[styles.inlineRow, styles.wrap]}>
              <BadgePill icon="layers" label={`${summary.providerCount} 供应商`} tone="primary" />
              <BadgePill icon="check-circle" label={`${summary.enabledCount}/${summary.accountCount} 可用`} tone="success" />
              {summary.issueCount > 0 && <BadgePill icon="alert" label={`${summary.issueCount} 需关注`} tone="warning" />}
            </View>
            <ProportionBar height={6} segments={[
              { key: 'sub', value: summary.subscriptionCount, color: p.primary },
              { key: 'key', value: summary.keyCount, color: p.warning },
            ]} />
          </View>
        </View>
      </Card>
    )}

    <Section title="供应商号池" icon="layers"
      action={visibleGroups.length > 0 ? (
        <Chip icon="chevron-down" label={allExpanded ? '收起全部' : '展开全部'} testID="accounts-toggle-all" onPress={toggleAllProviders} />
      ) : undefined} />

    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterBar}>
      {POOL_FILTERS.map(opt => {
        const badge = opt.key === 'issues' && summary.issueCount > 0 ? ` (${summary.issueCount})`
          : opt.key === 'account' ? ` (${summary.subscriptionCount})`
            : opt.key === 'key' ? ` (${summary.keyCount})` : '';
        return (
          <Chip key={opt.key} icon={opt.icon} label={`${opt.label}${badge}`} selected={filter === opt.key}
            testID={`accounts-filter-${opt.key}`} onPress={() => { animateExpand(reduced); setFilter(opt.key); }} />
        );
      })}
    </ScrollView>

    {!visibleGroups.length && (
      <Card style={styles.emptyCard}>
        <EmptyIllustration kind="accounts" size={76} />
        <Label weight="bold" size={15}>{allGroups.length === 0 ? '当前 Mac 暂无供应商账号' : '当前筛选下暂无账号'}</Label>
        <Label tone="muted" size={12} style={{ textAlign: 'center' }}>
          {allGroups.length === 0 ? '可点击右上角「添加供应商」接入 API Key，或在 Mac 端登录订阅账号。' : '切换至「全部」可查看所有供应商号池。'}
        </Label>
      </Card>
    )}

    {visibleGroups.map(([providerId, { name, provider, accounts }], index) => {
      const readOnly = !!allowedProvider && providerId !== allowedProvider;
      const expanded = expandedProviders.has(providerId);
      const canPickStrategy = canUpdate && provider && provider.accountCount > 1 && poolStrategies(provider).length > 0;
      const enabledNum = accounts.filter(a => a.enabled && a.signInStatus === 'ok').length;
      const strat = strategyMeta(provider?.poolStrategy);
      const weightMode = provider?.poolStrategy === 'weight';
      const weightShares = weightMode && accounts.length > 1 ? computeWeightShares(accounts) : [];

      return <Card key={providerId} style={expanded ? { borderColor: p.primary } : undefined}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          testID={`accounts-provider-toggle-${index}`} onPress={() => toggleProvider(providerId)}
          style={({ pressed }) => [styles.providerHead, { opacity: pressed ? 0.78 : 1 }]}>
          <BrandBadge id={providerId} label={name} size={38} />
          <View style={styles.copy}>
            <View style={[styles.inlineRow, styles.wrap]}>
              <Label size={16} weight="bold" numberOfLines={1} style={{ flexShrink: 1 }}>{name}</Label>
              <BadgePill label={`${enabledNum}/${provider?.accountCount ?? accounts.length} 可用`} tone={enabledNum > 0 ? 'success' : 'neutral'} />
              {readOnly && <BadgePill label="仅查看" />}
            </View>
            <View style={[styles.inlineRow, styles.wrap]}>
              {accounts.length > 0 && (
                <View style={styles.healthDots}>
                  {accounts.slice(0, 8).map(acc => {
                    const seat = seatStatusForAccount(acc.accountPin, snapshot.seatHealth);
                    const dotColor = !acc.enabled ? p.muted : acc.signInStatus === 'expired' ? p.danger : seat ? p.warning : p.success;
                    return <View key={acc.accountPin} style={[styles.healthDot, { backgroundColor: dotColor }]} />;
                  })}
                </View>
              )}
              {provider && <BadgePill icon="sliders" label={strat.shortTitle} tone="primary" />}
            </View>
          </View>
          <View style={[styles.chevronCircle, { backgroundColor: expanded ? p.primarySoft : p.soft }]}>
            <AnimatedChevron expanded={expanded} color={expanded ? p.primary : p.muted} />
          </View>
        </Pressable>

        <CollapsibleSection expanded={expanded} style={[styles.providerBody, { borderTopColor: p.border }]}>
          {provider && canEditModels && <ChoiceRow icon="sliders" label="管理模型" caption="选择整个供应商启用的模型"
            disclosure disabled={pending} testID={`accounts-models-provider-${index}`}
            onPress={() => setDialog({ kind: 'models', providerId, name })} />}
          {provider && (
            <PoolItem index={0}>
              <ChoiceRow icon="sliders" label={`池策略：${strat.title}`} caption={strat.description}
                disclosure={Boolean(canPickStrategy)} disabled={pending || !canPickStrategy}
                testID={`accounts-strategy-${index}`}
                onPress={() => { if (canPickStrategy) setDialog({ kind: 'strategy', providerId }); }} />
            </PoolItem>
          )}

          {weightShares.length > 1 && (
            <PoolItem index={1} style={[styles.weightBox, { backgroundColor: p.soft }]}>
              <Label size={12} weight="medium" tone="muted">流量权重占比</Label>
              <ProportionBar height={7} segments={weightShares.map((s, idx) => ({
                key: s.accountPin, value: s.sharePercent, color: p.chart[idx % p.chart.length]!,
              }))} />
              <View style={[styles.inlineRow, styles.wrap]}>
                {weightShares.map((s, idx) => (
                  <View key={s.accountPin} style={styles.weightLegend}>
                    <View style={[styles.healthDot, { backgroundColor: p.chart[idx % p.chart.length]! }]} />
                    <Label size={12} tone="muted" numberOfLines={1}>{s.label} {Math.round(s.sharePercent)}%</Label>
                  </View>
                ))}
              </View>
            </PoolItem>
          )}

          {!accounts.length && <Label tone="muted" size={12}>暂无可管理的账号</Label>}

          {accounts.map((account, row) => (
            <PoolItem key={account.accountPin} index={row + 1}>
              <AccountRow account={account} seat={seatStatusForAccount(account.accountPin, snapshot.seatHealth)}
                weightMode={weightMode} expanded={expandedAccounts.has(account.accountPin)}
                onToggleExpand={() => toggleAccount(account.accountPin)}
                probe={probes.get(account.accountPin)} probing={probing === account.accountPin}
                pending={pending} readOnly={readOnly} canUpdate={canUpdate} testID={`${index}-${row}`}
                onRename={() => setDialog({ kind: 'rename', accountPin: account.accountPin })}
                onModels={canEditModels ? () => setDialog({ kind: 'models', providerId, accountPin: account.accountPin,
                  name: formatAccountIdentity(account).primary }) : undefined}
                onWeight={() => setDialog({ kind: 'weight', accountPin: account.accountPin })}
                onTest={() => void measure(account.accountPin)}
                onEnable={enabled => void execute('更改账号状态失败', 'account.update', { accountPin: account.accountPin, enabled })} />
            </PoolItem>
          ))}

          {provider && <ProviderPolicies provider={provider} index={index} pending={pending || !canUpdate} execute={execute} />}
        </CollapsibleSection>
      </Card>;
    })}

    {dialog?.kind === 'strategy' && canUpdate && selectedProvider && <StrategySheet key={selectedProvider.providerId} provider={selectedProvider}
      pending={pending} execute={execute} onClose={closeWhenIdle} />}
    {canUpdate && (dialog?.kind === 'rename' || dialog?.kind === 'weight') && selectedAccount && <EditAccountSheet
      key={`${dialog.kind}-${selectedAccount.accountPin}`} kind={dialog.kind} account={selectedAccount}
      pending={pending} execute={execute} onClose={closeWhenIdle} />}
    {dialog?.kind === 'add' && canUpdate && <AddProviderSheet presets={snapshot.providerPresets} run={run} onClose={close} />}
    {dialog?.kind === 'models' && canEditModels && <AccountModelsSheet key={dialog.accountPin ?? dialog.providerId}
      providerId={dialog.providerId} accountPin={dialog.accountPin} name={dialog.name} run={run} onClose={close} />}
  </ScrollView>;
}

export function Accounts({ snapshot, run }: ScreenProps) {
  return <AccountsScreen key={snapshot.macInfo.macId} snapshot={snapshot} run={run} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { width: '100%', maxWidth: 640, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 28, gap: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  headerBadge: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  overviewCard: { padding: 12 },
  overviewRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  overviewCopy: { flex: 1, minWidth: 0, gap: 6 },
  toolbarLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  filterBar: { gap: 6, alignItems: 'center' },
  emptyCard: { alignItems: 'center', paddingVertical: 22, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wrap: { flexWrap: 'wrap' },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  providerHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  healthDots: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 4 },
  healthDot: { width: 7, height: 7, borderRadius: 4 },
  chevronCircle: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  providerBody: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, gap: 10 },
  weightBox: { borderRadius: 10, padding: 9, gap: 6 },
  weightLegend: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '48%' },
  account: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6 },
  accountRowMain: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  accountClickable: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 9 },
  avatarWrap: { position: 'relative' },
  statusMiniDot: { position: 'absolute', right: -1, bottom: -1, width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  accountRight: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  miniChevronBtn: { width: Platform.OS === 'android' ? 48 : 44, height: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center' },
  switchTarget: { minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center' },
  accountDrawer: { borderWidth: 1, borderRadius: 11, padding: 10, gap: 8 },
  drawerActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  drawerQuotas: { gap: 4 },
  drawerQuotaRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  policiesWrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 8 },
  policyToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, minHeight: 40 },
  policiesBody: { gap: 8, paddingHorizontal: 4 },
  policyDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  secretField: { gap: 5 },
  secretInput: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, paddingVertical: 9, minHeight: 48, fontSize: 15 },
});
