import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import type { BotConfig, BotConfigPatch, BotSlot, BotState } from '@magpie-mobile/protocol';
import type { RunAction } from '../screenProps';
import { ChoiceRow, ModelChoices } from '../screens/ScreenModelPicker';
import { CollapsibleSection, animateExpand, useReduceMotion } from '../motion';
import { Button, Card, Field, Label, Sheet, usePalette } from '../ui';
import { shortModelName } from '../screens/accountDisplay';

const rules = [
  ['cooldownAlert', '请求异常与持续高并发'], ['quotaLowAlert', '额度见底'], ['resetWasteAlert', '窗口临近重置'],
  ['expiryAlert', '登录及重置卡到期'], ['checkinAlert', '漏签与签到失败'],
] as const;
const thresholds = [
  ['quotaLowThreshold', '额度预警（已用 %）', 0, 100], ['resetLeadMinutes', '临近重置（分钟）', 1, 1440],
  ['resetUnderusedMax', '临期提示（已用低于 %）', 0, 100], ['resetCardLeadHours', '重置卡临期（小时）', 1, 168],
  ['checkinRemindHour', '漏签提醒（北京时间整点）', 0, 23],
] as const;
const messageOf = (error: unknown) => error instanceof Error ? error.message : '请检查 Mac 连接后再试';

function Toggle({ label, value, disabled, testID, save }: { label: string; value: boolean; disabled: boolean; testID: string; save: () => Promise<unknown> }) {
  const p = usePalette();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  return <View>
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value, disabled: disabled || pending, busy: pending }}
      testID={testID} disabled={disabled || pending} style={styles.toggle}
      onPress={() => {
        if (busy.current) return;
        busy.current = true;
        setPending(true); setFailure('');
        void save().catch(error => setFailure(messageOf(error))).finally(() => { busy.current = false; setPending(false); });
      }}>
      <Label style={styles.flex} weight="medium">{label}</Label>
      <View style={[styles.indicator, { backgroundColor: value ? p.primarySoft : p.soft }]}>
        <Label tone={value ? 'primary' : 'muted'} weight="medium">{pending ? '正在保存' : value ? '开启' : '关闭'}</Label>
      </View>
    </Pressable>
    {failure ? <Label size={13} tone="danger">{failure}</Label> : null}
  </View>;
}

function ModelSlot({ state, slot, run, online }: { state: BotState; slot: BotSlot; run: RunAction; online: boolean }) {
  const reduced = useReduceMotion();
  const title = slot === 'primary' ? '主模型' : '备用模型';
  const saved = state.config[`${slot}Model`] ?? '';
  const savedPin = state.config[`${slot}AccountPin`] ?? '';
  const [model, setModel] = useState(saved);
  const [pin, setPin] = useState(savedPin);
  const [selecting, setSelecting] = useState(false);
  const [selectSeat, setSelectSeat] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; failed: boolean }>();
  const [pending, setPending] = useState<'test' | 'save'>();
  const dirty = useRef(false);
  const running = useRef(false);
  useEffect(() => {
    if (!dirty.current) { setModel(saved); setPin(savedPin); }
  }, [saved, savedPin]);
  const selection = state.models.find(item => item.id === model);
  const seat = selection?.accounts.find(a => a.accountPin === pin);
  const disabled = !online || !!pending;
  async function submit(method: 'test' | 'save') {
    if (running.current) return;
    running.current = true;
    setPending(method);
    setFeedback(undefined);
    try {
      if (method === 'test') {
        const result = await run('bot.selfTest', { slot, target: { model, accountPin: pin || undefined } });
        const check = result.botSelfTest;
        if (!check) throw new Error('宿主没有返回自检结果');
        setFeedback({ text: check.ok ? `${shortModelName(check.target.model)} 已连通 · ${check.latencyMs} ms` : check.errorText, failed: !check.ok });
      } else {
        await run('bot.configure', { [`${slot}Model`]: model || null, [`${slot}AccountPin`]: pin || null });
        dirty.current = false;
        setFeedback({ text: '已保存', failed: false });
      }
    } catch (error) { setFeedback({ text: messageOf(error), failed: true }); }
    finally { running.current = false; setPending(undefined); }
  }

  return <Card>
    <Label size={16} weight="bold">{title}</Label>
    <ChoiceRow label={model ? shortModelName(model) : `选择${title}`} caption={selection?.providerName ?? (model ? '当前模型暂不可用' : undefined)}
      icon="brain" disclosure disabled={disabled} testID={`bot-${slot}-model`} onPress={() => { animateExpand(reduced); setSelecting(value => !value); }} />
    <CollapsibleSection expanded={selecting}>
      <ModelChoices models={state.models.map(item => item.id)}
        providers={state.models.map(item => ({ providerId: item.id.split('/')[0]!, providerName: item.providerName }))}
        selected={model} disabled={disabled} testID={`bot-${slot}-pick`} special={{ model: '', label: `清除${title}` }}
        onSelect={value => {
          animateExpand(reduced);
          if (value !== model) { dirty.current = true; setModel(value); setPin(''); setFeedback(undefined); }
          setSelecting(false); setSelectSeat(false);
        }} />
    </CollapsibleSection>
    {model ? <ChoiceRow label={seat?.displayLabel ?? (pin ? '原账号暂不可用' : '由供应商号池选择')} caption="固定账号"
      icon="user" disclosure disabled={disabled || !selection} testID={`bot-${slot}-seat`} onPress={() => { animateExpand(reduced); setSelectSeat(value => !value); }} /> : null}
    <CollapsibleSection expanded={Boolean(selectSeat && selection)} style={styles.stack}>
      {selection && <>
        <ChoiceRow label="由供应商号池选择" selected={!pin} disabled={disabled} onPress={() => {
          animateExpand(reduced); dirty.current = true; setPin(''); setSelectSeat(false); setFeedback(undefined);
        }} />
        {selection.accounts.map(account => <ChoiceRow key={account.accountPin} label={account.displayLabel} selected={pin === account.accountPin} disabled={disabled}
          onPress={() => { animateExpand(reduced); dirty.current = true; setPin(account.accountPin); setSelectSeat(false); setFeedback(undefined); }}
          testID={`bot-${slot}-seat-option-${account.accountPin}`} />)}
      </>}
    </CollapsibleSection>
    <View style={styles.row}>
      <Button label={pending === 'test' ? '正在测试…' : '测试连接'} variant="secondary" disabled={disabled || !model} testID={slot === 'primary' ? 'bot-self-test' : 'bot-fallback-self-test'} onPress={() => void submit('test')} />
      <Button label={pending === 'save' ? '正在保存…' : `保存${title}`} disabled={disabled || (saved === model && savedPin === pin)}
        testID={`bot-${slot}-save`} onPress={() => void submit('save')} />
    </View>
    {feedback && <View accessibilityLiveRegion="polite"><Label size={13} tone={feedback.failed ? 'danger' : 'success'}>{feedback.text}</Label></View>}
  </Card>;
}

function Thresholds({ config, run, online }: { config: BotConfig; run: RunAction; online: boolean }) {
  const [draft, setDraft] = useState<Partial<Record<typeof thresholds[number][0], string>>>({});
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  async function save() {
    if (locked.current) return;
    const rules: BotConfigPatch['rules'] = {};
    for (const [key, label, min, max] of thresholds) {
      const raw = draft[key];
      if (raw === undefined) continue;
      const number = Number(raw);
      if (!raw.trim() || !Number.isFinite(number) || number < min || number > max ||
        (key !== 'quotaLowThreshold' && key !== 'resetUnderusedMax' && !Number.isInteger(number))) {
        return setFeedback(`${label}须为 ${min} 至 ${max} 的${key === 'quotaLowThreshold' || key === 'resetUnderusedMax' ? '数值' : '整数'}。`);
      }
      rules[key] = number;
    }
    locked.current = true;
    setBusy(true); setFeedback('');
    try { await run('bot.configure', { rules }); setDraft({}); }
    catch (error) { setFeedback(messageOf(error)); }
    finally { setBusy(false); locked.current = false; }
  }
  return <Card>
    {thresholds.map(([key, label]) => <Field key={key} label={label} keyboardType="decimal-pad" testID={`bot-threshold-${key}`}
      value={draft[key] ?? String(config.rules[key])} onChangeText={text => setDraft(current => ({ ...current, [key]: text }))} />)}
    <Button label={busy ? '正在保存…' : '保存阈值'} disabled={!online || busy || !Object.keys(draft).length} onPress={() => void save()} />
    {feedback ? <Label tone="danger">{feedback}</Label> : null}
  </Card>;
}

export function BotSettingsSheet({ state, run, online, onClose }: { state: BotState; run: RunAction; online: boolean; onClose: () => void }) {
  const reduced = useReduceMotion();
  const [fallback, setFallback] = useState(false);
  const [custom, setCustom] = useState(false);
  return <Sheet title="管家设置" onClose={onClose}>
    <Card>
      <Toggle label="开启巡检" value={state.config.enabled} disabled={!online} testID="bot-setting-enabled"
        save={() => run('bot.configure', { enabled: !state.config.enabled })} />
    </Card>
    <ModelSlot slot="primary" state={state} run={run} online={online} />
    <ChoiceRow label="备用模型" caption={state.config.fallbackModel ? shortModelName(state.config.fallbackModel) : undefined}
      onPress={() => { animateExpand(reduced); setFallback(value => !value); }} disclosure testID="bot-fallback-expand" />
    <CollapsibleSection expanded={fallback}><ModelSlot slot="fallback" state={state} run={run} online={online} /></CollapsibleSection>
    <Card>
      <Label size={16} weight="bold">提醒</Label>
      {rules.map(([key, label]) => <Toggle key={key} label={label} value={state.config.rules[key]} disabled={!online}
        testID={`bot-rule-${key}`} save={() => run('bot.configure', { rules: { [key]: !state.config.rules[key] } })} />)}
      <Toggle label="Mac 系统通知" value={state.config.macSystemNotify} disabled={!online} testID="bot-mac-notify"
        save={() => run('bot.configure', { macSystemNotify: !state.config.macSystemNotify })} />
    </Card>
    <ChoiceRow label="自定义阈值" onPress={() => { animateExpand(reduced); setCustom(value => !value); }} disclosure testID="bot-thresholds-expand" />
    <CollapsibleSection expanded={custom}><Thresholds config={state.config} run={run} online={online} /></CollapsibleSection>
  </Sheet>;
}

const styles = StyleSheet.create({
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: Platform.OS === 'android' ? 48 : 44 },
  flex: { flex: 1 },
  indicator: { paddingVertical: 5, paddingHorizontal: 10, borderRadius: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stack: { gap: 6 },
});
