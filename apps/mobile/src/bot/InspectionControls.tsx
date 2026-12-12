import { memo, useCallback, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { Button, Chip, Field, Label, usePalette } from '../ui';
import type { Tone } from '../ui';
import { Icon } from '../icons';
import type { IconName } from '../icons';

export const styles = StyleSheet.create({
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  row: { minHeight: 49, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, alignItems: 'center' },
  group: { borderRadius: 15, overflow: 'hidden' },
  content: { padding: 16, paddingBottom: 30, gap: 16 },
  inset: { padding: 15, gap: 10 },
  nav: { paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth },
  navButton: { minWidth: 74, minHeight: 44, flexDirection: 'row', gap: 3, alignItems: 'center' },
  bar: { padding: 14, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
});
export function Group({ children, title, action }: { children: ReactNode; title?: string; action?: ReactNode }) {
  const p = usePalette();
  return <View style={{ gap: 7 }}>
    {title && <View style={[styles.spread, { paddingHorizontal: 4 }]}>
      <Label weight="medium" size={15} tone="muted">{title}</Label>{action}
    </View>}
    <View style={[styles.group, { backgroundColor: p.surface }]}>{children}</View>
  </View>;
}
export const Line = memo(function Line({ title, detail, value, icon, tone = 'muted', onPress, testID, checked, disabled }: {
  title: string; detail?: string; value?: string; icon?: IconName; tone?: Tone; onPress?(): void;
  testID?: string; checked?: boolean; disabled?: boolean;
}) {
  const p = usePalette();
  return <Pressable disabled={disabled || !onPress} onPress={onPress} testID={testID}
    accessibilityRole={checked !== undefined ? 'checkbox' : onPress ? 'button' : undefined}
    accessibilityState={{ checked, disabled }}
    style={({pressed}) => [styles.row, { backgroundColor: pressed ? p.soft : p.surface,
      borderBottomWidth: StyleSheet.hairlineWidth, borderColor: p.border, opacity: disabled ? 0.5 : 1 }]}>
    {icon && <Icon name={icon} size={19} color={p[tone]} />}
    <View style={{ flex: 1, gap: 4 }}>
      <Label size={16}>{title}</Label>
      {!!detail && <Label size={13} tone="muted">{detail}</Label>}
    </View>
    {value !== undefined && <Label tone={tone} size={15} weight="medium" style={{ maxWidth: '48%', textAlign: 'right' }}>{value}</Label>}
    {checked !== undefined ? <View style={{ width: 23, height: 23, borderRadius: 12, borderWidth: 1.5,
      borderColor: checked ? p.primary : p.muted, backgroundColor: checked ? p.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      {checked && <Icon name="check" size={17} color={p.onPrimary} />}
    </View> : !!onPress && <Icon name="chevron-right" size={15} color={p.muted} />}
  </Pressable>;
});

type Item = { id: string; label: string; enabled?: boolean };
const PickRow = memo(function PickRow({ item, checked, toggle }: { item: Item; checked: boolean; toggle(id: string): void }) {
  return <Line title={item.label} checked={checked} value={item.enabled === undefined ? undefined : item.enabled ? '已启用' : '未启用'}
    onPress={() => toggle(item.id)} />;
});
export function Picker({ items, accounts, single, initial, confirm }: {
  items: Item[]; accounts: boolean; single?: boolean; initial: string[] | null; confirm(value: string[] | null): void;
}) {
  const p = usePalette();
  const [keyword, search] = useState('');
  const [status, filter] = useState('全部');
  const [selected, select] = useState(() => new Set(initial ?? items.map(item => item.id)));
  const toggle = useCallback((id: string) => select(old => {
    if (single) return new Set([id]);
    const result = new Set(old);
    if (result.has(id)) result.delete(id); else result.add(id);
    return result;
  }), [single]);
  const visible = useMemo(() => items.filter(item => item.label.toLowerCase().includes(keyword.trim().toLowerCase()) &&
    (status === '全部' || (accounts ? item.enabled === (status === '已启用') : selected.has(item.id) === (status === '已选')))),
    [items, accounts, keyword, status, selected]);
  function bulk(add: boolean) {
    const next = new Set(selected);
    for (const item of visible) if (add) next.add(item.id); else next.delete(item.id);
    select(next);
  }
  const all = items.length === selected.size && items.every(item => selected.has(item.id));
  return <>
    <View style={styles.inset}>
      <Field label={accounts ? '搜索账号' : '搜索模型'} value={keyword} onChangeText={search} placeholder="输入关键词"
        testID={accounts ? 'fingerprint-account-keyword' : 'fingerprint-model-keyword'} />
      <View style={styles.wrap}>{(accounts ? ['全部','已启用','未启用'] : ['全部','已选','未选']).map(v =>
        <Chip key={v} label={v} selected={status === v} onPress={() => filter(v)} />)}</View>
      <View style={styles.spread}>
        <Label tone="muted">{visible.length} 项</Label>
        {single ? <Chip label="全部模型" onPress={() => confirm(null)} /> : <>
        <Chip label="全选筛选项" onPress={() => bulk(true)} testID="fingerprint-select-all" />
        <Chip label="取消筛选项" onPress={() => bulk(false)} testID="fingerprint-clear-matches" /></>}
      </View>
    </View>
    <FlatList data={visible} keyboardShouldPersistTaps="handled" keyExtractor={item => item.id} windowSize={7}
      style={{ flex: 1, marginHorizontal: 16, borderRadius: 14 }} initialNumToRender={12}
      renderItem={({item}) => <PickRow item={item} checked={selected.has(item.id)} toggle={toggle} />}
      ListEmptyComponent={<Label tone="muted">没有匹配项</Label>} />
    <View style={[styles.bar, { borderColor: p.border }]}>
      <Button testID="fingerprint-confirm" label={`确定（已选 ${selected.size}）`} disabled={!selected.size || selected.size > 500}
        onPress={() => confirm(all ? null : [...selected])} />
    </View>
  </>;
}

const days = ['周日','周一','周二','周三','周四','周五','周六'];
export function Schedule({ cron, change }: { cron: string; change(value: string): void }) {
  const fields = /^(\d+) (\d+(?:,\d+)*) \* \* (\*|[0-6])$/.exec(cron);
  const [mode, modeSet] = useState(!cron ? '关闭' : !fields ? 'Cron' : fields[2]!.includes(',') ? '自定义' : fields[3] === '*' ? '每天' : '每周');
  const [hours, setHours] = useState(() => fields?.[2]?.split(',').map(Number) ?? [8]);
  const [minute, setMinute] = useState(Number(fields?.[1] ?? 0));
  const [day, setDay] = useState(fields && fields[3] !== '*' ? Number(fields[3]) : 1);
  function update(next = mode, h = hours, m = minute, d = day) {
    modeSet(next);
    if (next === 'Cron') return;
    const chosen = next === '自定义' ? h : [h[0]!];
    setHours(chosen); setMinute(m); setDay(d);
    change(next === '关闭' ? '' : `${m} ${chosen.join(',')} * * ${next === '每周' ? d : '*'}`);
  }
  return <View style={styles.inset}>
    <View style={styles.wrap}>{['关闭','每天','每周','自定义','Cron'].map(v =>
      <Chip key={v} label={v} selected={v === mode} onPress={() => update(v)} />)}</View>
    {mode === 'Cron' ? <Field label="高级 Cron · 五字段，留空关闭" value={cron} onChangeText={change} testID="fingerprint-cron" /> :
      mode !== '关闭' && <>
        {mode === '每周' && <View style={styles.wrap}>{days.map((v,i) => <Chip label={v} key={v} selected={i === day}
          onPress={() => update(mode, hours, minute, i)} />)}</View>}
        <View style={styles.spread}>
          {mode !== '自定义' && <>
          <Chip label="− 时" onPress={() => update(mode, [(hours[0]! + 23) % 24])} />
          <Chip label="+ 时" onPress={() => update(mode, [(hours[0]! + 1) % 24])} /></>}
          <Chip label="− 分" onPress={() => update(mode, hours, (minute + 59) % 60)} />
          <Chip label="+ 分" onPress={() => update(mode, hours, (minute + 1) % 60)} />
        </View>
        <Label size={18} weight="medium">{hours.map(n => String(n).padStart(2,'0') + ':' + String(minute).padStart(2,'0')).join('、')}</Label>
        {mode === '自定义' && <View style={styles.wrap}>{Array.from({length:24}, (_,i) =>
          <Chip key={i} label={i + ' 时'} selected={hours.includes(i)} disabled={hours.length === 1 && hours[0] === i}
            onPress={() => update(mode, hours.includes(i) ? hours.filter(v => v !== i) : [...hours,i].sort((a,b) => a-b))} />)}</View>}
      </>}
  </View>;
}
