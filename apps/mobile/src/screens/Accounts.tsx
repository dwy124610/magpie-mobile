import type { MagpieStateSnapshot } from '@magpie-mobile/protocol';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import type { ScreenProps } from '../screenProps';
import { Button, Card, Chip, Field, Label, Sheet, usePalette } from '../ui';
import { ChoiceRow } from './ScreenModelPicker';
import { useScreenAction } from './screenHelpers';

type Account = MagpieStateSnapshot['quotas'][number];
type Provider = MagpieStateSnapshot['providers'][number];
type Preset = MagpieStateSnapshot['providerPresets'][number];
type Execute = ReturnType<typeof useScreenAction>['execute'];
type Dialog = { kind: 'strategy'; providerId: string } | { kind: 'rename' | 'weight'; accountPin: string }
  | { kind: 'add' } | { kind: 'unbind' };
type ProviderGroup = { name: string; provider?: Provider; accounts: Account[] };
type ProbeResult = { latencyMs: number } | { failure: string };

function accountLabel(account: Account) {
  return account.displayLabel || (account.kind === 'key' ? 'API Key 账号' : '订阅账号');
}

function providerGroups(providers: Provider[], accounts: Account[]) {
  const groups = new Map<string, ProviderGroup>(providers.map(provider => [provider.providerId, {
    provider, name: provider.providerName || '供应商', accounts: [],
  }]));
  for (const account of accounts) {
    const group = groups.get(account.providerId);
    if (group) group.accounts.push(account);
    else groups.set(account.providerId, { name: account.providerName || '供应商', accounts: [account] });
  }
  return [...groups];
}

function poolStrategies(provider: Provider) {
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

function AccountRow({ account, weightMode, probe, probing, pending, readOnly, canUpdate, testID, onRename, onWeight, onTest, onEnable }: {
  account: Account; weightMode: boolean; probe?: ProbeResult; probing: boolean; pending: boolean; readOnly: boolean; canUpdate: boolean; testID: string;
  onRename: () => void; onWeight: () => void; onTest: () => void; onEnable: (enabled: boolean) => void;
}) {
  const p = usePalette();
  const displayLabel = accountLabel(account);
  return <View style={[styles.account, { borderColor: p.border }]}>
    <View style={styles.row}>
      <View style={styles.copy}>
        <Label weight="medium">{displayLabel}</Label>
        {account.signInStatus === 'expired' && <Label size={12} tone="warning">登录已失效</Label>}
      </View>
      {readOnly ? <Label size={12} tone="muted">{account.enabled ? '已启用' : '已停用'}</Label> : <View style={styles.controls}>
        <Chip label="改名" onPress={onRename} disabled={pending || !canUpdate} testID={`accounts-rename-${testID}`} />
        <Chip label={probing ? '测速中…' : '测速'} onPress={onTest} disabled={pending} testID={`accounts-test-${testID}`} />
        <AccountSwitch testID={`accounts-enabled-${testID}`} label={`${displayLabel}，启用账号`}
          disabled={pending || !canUpdate} value={account.enabled} onChange={onEnable} />
      </View>}
    </View>
    {(weightMode || (!probing && probe)) && <View style={styles.row}>
      {weightMode && <Chip label={`权重：${account.weight ?? '未设置'}`} tone="primary"
        disabled={pending} onPress={readOnly ? undefined : onWeight} testID={`accounts-weight-${testID}`} />}
      {!probing && probe && <View accessibilityLiveRegion="polite" testID={`accounts-latency-${testID}`}>
        {'latencyMs' in probe ? <Label size={12} weight="medium" tone="success">✓ {Math.round(probe.latencyMs)}ms</Label>
          : <Label size={12} tone="danger">{probe.failure}</Label>}
      </View>}
    </View>}
  </View>;
}

function ProviderPolicies({ provider, index, pending, execute }: { provider: Provider; index: number; pending: boolean; execute: Execute }) {
  const p = usePalette();
  return <View style={[styles.policies, { borderColor: p.border }]}>
    <Label size={14} weight="bold">限流与容错策略</Label>
    <View style={styles.row}>
      <View style={styles.copy}>
        <Label size={13}>遇 429 限流立即重试（不进冷却）</Label>
        <Label tone="muted" size={12}>限流后不进入冷却，后续请求仍可使用该号池。</Label>
      </View>
      <AccountSwitch label={`${provider.providerName}，遇 429 限流立即重试`} testID={`accounts-limit-rest-off-${index}`}
        disabled={pending} value={provider.limitRestOff} onChange={limitRestOff => void execute('更新 429 限流策略失败', 'provider.setPoolAndPolicy', {
          providerId: provider.providerId, limitRestOff,
        })} />
    </View>
    <View style={[styles.row, styles.policyDivider, { borderColor: p.border }]}>
      <View style={styles.copy}><Label size={13}>遇 5xx 不冷却</Label></View>
      <AccountSwitch label={`${provider.providerName}，遇 5xx 不冷却`} testID={`accounts-rest-cap-off-${index}`}
        disabled={pending} value={provider.restCapOff} onChange={restCapOff => void execute('更新 5xx 容错策略失败', 'provider.setPoolAndPolicy', {
          providerId: provider.providerId, restCapOff,
        })} />
    </View>
  </View>;
}

function StrategySheet({ provider, pending, execute, onClose }: { provider: Provider; pending: boolean; execute: Execute; onClose: () => void }) {
  const strategies = poolStrategies(provider);
  return <Sheet title="选择池策略" onClose={onClose}>
    <Label weight="medium">{provider.providerName}</Label>
    {strategies.map((strategy, index) => <ChoiceRow key={strategy} label={strategy}
      caption={strategy === 'weight' ? '按账号权重分配请求' : undefined}
      selected={strategy === provider.poolStrategy} onPress={() => {
        if (strategy === provider.poolStrategy) { onClose(); return; }
        void execute('更新池策略失败', 'provider.setPoolAndPolicy', { providerId: provider.providerId, poolStrategy: strategy })
          .then(result => { if (result) onClose(); });
      }} disabled={pending} testID={`accounts-strategy-option-${index}`} />)}
  </Sheet>;
}

function EditAccountSheet({ kind, account, pending, execute, onClose }: {
  kind: 'rename' | 'weight'; account: Account; pending: boolean; execute: Execute; onClose: () => void;
}) {
  const [draft, setDraft] = useState(kind === 'rename' ? account.displayLabel : String(account.weight ?? ''));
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
  return <Sheet title={kind === 'rename' ? '修改备注名' : '调整账号权重'} onClose={onClose}>
    <Label weight="medium">{accountLabel(account)}</Label>
    <Field label={kind === 'rename' ? '备注名' : '权重'} value={draft} onChangeText={text => { setDraft(text); setError(''); }}
      keyboardType={kind === 'weight' ? 'decimal-pad' : undefined} testID={`accounts-${kind}-value`}
      placeholder={kind === 'rename' ? '留空恢复默认显示名称' : '例如 1'} />
    {error ? <View accessibilityLiveRegion="polite"><Label tone="danger" size={13}>{error}</Label></View> : null}
    <Button label={pending ? '保存中…' : '保存'} disabled={pending} testID={`accounts-${kind}-save`} onPress={() => void save()} />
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

  function close() {
    setApiKey('');
    onClose();
  }
  function back() {
    setApiKey('');
    setAlias('');
    setError('');
    setPreset(undefined);
  }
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
      {presets.map((item, index) => <ChoiceRow key={item.id} label={item.name}
        caption={item.authKind === 'api_key' ? '使用 API Key' : '需在 Mac 浏览器授权'}
        disclosure testID={`accounts-add-preset-${index}`} onPress={() => setPreset(item)} />)}
    </> : <>
      <Label size={16} weight="bold">{preset.name}</Label>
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
          <Field label="备注名（选填）" value={alias} onChangeText={setAlias} testID="accounts-add-alias" />
        </>}
        {error ? <View accessibilityLiveRegion="polite"><Label tone="danger" size={13}>{error}</Label></View> : null}
        <Button label={submitting ? '添加中…' : '确认添加'} disabled={submitting || !apiKey.trim()}
          testID="accounts-add-submit" onPress={() => void submit()} />
        <Button label="返回选择" variant="secondary" disabled={submitting} testID="accounts-add-back" onPress={back} />
      </>}
    </>}
  </Sheet>;
}

function UnbindSheet({ hostname, unbind, onClose }: { hostname: string; unbind: ScreenProps['unbind']; onClose: () => void }) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function confirm() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    try {
      await unbind();
      onClose();
    } catch {
      setError(true);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return <Sheet title="移除当前绑定的 Mac？" onClose={() => { if (!locked.current) onClose(); }}>
    <Label tone="muted">这将解除此手机与「{hostname || '当前 Mac'}」的绑定。其他已绑定的 Mac 不受影响；再次访问此 Mac 需要重新扫码。</Label>
    {error && <View accessibilityLiveRegion="polite"><Label tone="danger">未能确认解除绑定，请检查连接后重试。</Label></View>}
    <Button label={busy ? '正在移除…' : '确认移除'} variant="danger" disabled={busy} testID="accounts-unbind-confirm"
      onPress={() => void confirm()} />
    <Button label="取消" variant="secondary" disabled={busy} testID="accounts-unbind-cancel" onPress={onClose} />
  </Sheet>;
}

function AccountsScreen({ snapshot, run, unbind }: Pick<ScreenProps, 'snapshot' | 'run' | 'unbind'>) {
  const [dialog, setDialog] = useState<Dialog>();
  const [probing, setProbing] = useState<string>();
  const [probes, setProbes] = useState<ReadonlyMap<string, ProbeResult>>(() => new Map());
  const { pending, execute } = useScreenAction(run);
  const { allowedProvider } = snapshot;
  const canUpdate = !allowedProvider && snapshot.canUpdateAccounts !== false;
  const groups = useMemo(() => providerGroups(snapshot.providers, snapshot.quotas), [snapshot.providers, snapshot.quotas]);
  const selectedProvider = dialog?.kind === 'strategy' ? snapshot.providers.find(provider => provider.providerId === dialog.providerId) : undefined;
  const selectedAccount = dialog?.kind === 'rename' || dialog?.kind === 'weight'
    ? snapshot.quotas.find(account => account.accountPin === dialog.accountPin) : undefined;
  const close = () => setDialog(current => current === dialog ? undefined : current);
  const closeWhenIdle = () => { if (!pending) close(); };

  async function measure(accountPin: string) {
    setProbing(accountPin);
    const result = await execute('测速失败', 'account.test', { accountPin });
    const probe: ProbeResult = result?.latencyMs !== undefined ? { latencyMs: result.latencyMs }
      : { failure: result ? 'Mac 未返回延迟，请重新测速。' : '测速失败' };
    setProbes(current => new Map(current).set(accountPin, probe));
    setProbing(undefined);
  }

  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
    <View style={styles.row}>
      <Label size={22} weight="bold">号池管理</Label>
      {!allowedProvider && <Chip label="+ 添加供应商" tone="primary" disabled={pending} onPress={() => setDialog({ kind: 'add' })} testID="accounts-add" />}
    </View>
    {!canUpdate && snapshot.quotas.length > 0 && <Label tone="muted">{allowedProvider
      ? '当前 Mac 的供应商白名单限制了账号启停和改名。'
      : '要启停账号或改名，请在 Mac 的 Magpie 中打开「设置 → 网络与共享 → 浏览器访问」，选择「本机」。'}</Label>}
    {!groups.length && <Card><Label tone="muted">当前 Mac 暂无供应商账号。</Label></Card>}
    {groups.map(([providerId, { name, provider, accounts }], index) => {
      const readOnly = !!allowedProvider && providerId !== allowedProvider;
      const canPickStrategy = !readOnly && provider && provider.accountCount > 1 && poolStrategies(provider).length > 0;
      return <Card key={providerId}>
        <View style={styles.row}>
          <View style={styles.copy}>
            <Label size={16} weight="bold">{name}（{provider?.accountCount ?? accounts.length}）</Label>
            {readOnly && <Label size={12} tone="muted">仅供查看</Label>}
          </View>
          {provider && <Chip label={`池策略：${provider.poolStrategy || '未设置'}${canPickStrategy ? ' ▾' : ''}`}
            onPress={canPickStrategy ? () => setDialog({ kind: 'strategy', providerId }) : undefined}
            disabled={pending} testID={`accounts-strategy-${index}`} />}
        </View>
        {!accounts.length && <Label tone="muted" size={12}>暂无可管理的账号</Label>}
        {accounts.map((account, row) => <AccountRow key={account.accountPin} account={account} weightMode={provider?.poolStrategy === 'weight'}
          probe={probes.get(account.accountPin)} probing={probing === account.accountPin} pending={pending} readOnly={readOnly} canUpdate={canUpdate} testID={`${index}-${row}`}
          onRename={() => setDialog({ kind: 'rename', accountPin: account.accountPin })}
          onWeight={() => setDialog({ kind: 'weight', accountPin: account.accountPin })}
          onTest={() => void measure(account.accountPin)}
          onEnable={enabled => void execute('更改账号状态失败', 'account.update', { accountPin: account.accountPin, enabled })} />)}
        {provider && <ProviderPolicies provider={provider} index={index} pending={pending || readOnly} execute={execute} />}
      </Card>;
    })}
    <Button label="移除当前绑定的 Mac" variant="danger" disabled={pending} testID="accounts-unbind"
      onPress={() => setDialog({ kind: 'unbind' })} />
    {dialog?.kind === 'strategy' && selectedProvider && <StrategySheet key={selectedProvider.providerId} provider={selectedProvider}
      pending={pending} execute={execute} onClose={closeWhenIdle} />}
    {((dialog?.kind === 'rename' && canUpdate) || dialog?.kind === 'weight') && selectedAccount && <EditAccountSheet
      key={`${dialog.kind}-${selectedAccount.accountPin}`} kind={dialog.kind} account={selectedAccount}
      pending={pending} execute={execute} onClose={closeWhenIdle} />}
    {dialog?.kind === 'add' && !allowedProvider && <AddProviderSheet presets={snapshot.providerPresets} run={run} onClose={close} />}
    {dialog?.kind === 'unbind' && <UnbindSheet hostname={snapshot.macInfo.hostname} unbind={unbind} onClose={close} />}
  </ScrollView>;
}

export function Accounts({ snapshot, run, unbind }: ScreenProps) {
  return <AccountsScreen key={snapshot.macInfo.macId} snapshot={snapshot} run={run} unbind={unbind} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  copy: { flexGrow: 1, flexShrink: 1, minWidth: 104, gap: 3 },
  switchTarget: { minHeight: 48, justifyContent: 'center' },
  account: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 4 },
  policies: { paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, gap: 3 },
  policyDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 2 },
  secretField: { gap: 5 },
  secretInput: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, minHeight: 48, fontSize: 15 },
});
