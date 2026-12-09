import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { BadgePill, Button, Card, Field, Label, Segmented, usePalette } from '../ui';

const pageSize = 25;
const filters = ['全部', '已启用', '未启用'];
type Account = { id: string; label: string; enabled: boolean };

export function ModelTraceAccountPicker({ accounts, selection, onChange, disabled }: {
  accounts: Account[]; selection: string[] | null; onChange(ids: string[] | null): void; disabled: boolean;
}) {
  const p = usePalette();
  const { width } = useWindowDimensions();
  const columns = width >= 1100 ? 5 : width >= 680 ? 3 : width >= 360 ? 2 : 1;
  const [status, setStatus] = useState(filters[0]!);
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const search = keyword.trim().toLowerCase();
  const matches = accounts.filter(account => (status === '全部' || account.enabled === (status === '已启用')) &&
    account.label.toLowerCase().includes(search));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.min(page, pages);
  const offset = (current - 1) * pageSize;
  const visible = matches.slice(offset, offset + pageSize);
  const selected = new Set(selection ?? accounts.map(account => account.id));
  const checked = matches.filter(account => selected.has(account.id)).length;
  const selectedCount = accounts.filter(account => selected.has(account.id)).length;
  const all = matches.length > 0 && checked === matches.length;

  function toggle(group: Account[], choose: boolean) {
    for (const { id } of group) {
      if (choose) selected.add(id); else selected.delete(id);
    }
    onChange([...selected]);
  }

  return <Card>
    <View style={styles.spread}>
      <Label weight="bold">检测账号</Label>
      <Label size={13} tone="muted">已选 {selectedCount} / {accounts.length}</Label>
    </View>
    <Segmented values={filters} selected={status} onChange={value => { Keyboard.dismiss(); setStatus(value); setPage(1); }} />
    <Field label="账号关键词" placeholder="搜索账号关键词" testID="fingerprint-account-keyword" value={keyword} keyboardType="email-address"
      onChangeText={value => { setKeyword(value); setPage(1); }} />
    <View style={styles.spread}>
      <Button variant="ghost" label="清除筛选" testID="fingerprint-reset-account-filters"
        disabled={status === '全部' && !keyword} onPress={() => { Keyboard.dismiss(); setStatus('全部'); setKeyword(''); setPage(1); }} />
      <Button variant="ghost" label="清空已选" testID="fingerprint-clear-account-selection"
        disabled={disabled || selected.size === 0} onPress={() => onChange([])} />
    </View>
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: all || (checked > 0 && 'mixed'), disabled: disabled || !matches.length }}
      disabled={disabled || !matches.length} testID="fingerprint-select-matching-accounts" style={styles.bulk}
      onPress={() => {
        if (!all && status === '全部' && !search) onChange(null);
        else toggle(matches, !all);
      }}>
      <Label tone={disabled || !matches.length ? 'muted' : 'primary'} weight="medium">{all ? '取消全选筛选结果' : '全选筛选结果'}</Label>
    </Pressable>
    <Label size={13} tone="muted">匹配 {matches.length} 个{visible.length ? ` · 当前显示 ${offset + 1}–${offset + visible.length}` : ''}</Label>
    <View style={styles.spread}>
      <Button variant="secondary" label="上一页" testID="fingerprint-accounts-previous" disabled={current <= 1} onPress={() => setPage(current - 1)} />
      <Label size={13}>{current} / {pages}</Label>
      <Button variant="secondary" label="下一页" testID="fingerprint-accounts-next" disabled={current >= pages} onPress={() => setPage(current + 1)} />
    </View>
    {!visible.length && <Label tone="muted">{accounts.length ? '没有匹配的账号，请调整筛选条件。' : '暂无可检测账号。'}</Label>}
    <View style={styles.grid}>
      {visible.map(account => {
        const checked = selected.has(account.id);
        const state = account.enabled ? '已启用' : '未启用';
        return <Pressable key={account.id} accessibilityRole="checkbox" accessibilityLabel={`${account.label}，${state}`}
          accessibilityState={{ checked, disabled }} disabled={disabled}
          onPress={() => toggle([account], !checked)}
          style={[styles.tile, { flexBasis: `${(100 - 2 * (columns - 1)) / columns}%`, borderColor: checked ? p.primary : p.border, backgroundColor: checked ? p.primarySoft : p.surface }]}>
          <View style={[styles.checkbox, { borderColor: checked ? p.primary : p.muted, backgroundColor: checked ? p.primary : p.surface }]}>
            {checked && <Label size={12} weight="bold" style={{ color: p.onPrimary }}>✓</Label>}
          </View>
          <View style={styles.tileText}>
            <Label size={13} weight="medium" numberOfLines={2}>{account.label}</Label>
            <BadgePill label={state} tone={account.enabled ? 'success' : 'neutral'} style={{ alignSelf: 'flex-start' }} />
          </View>
        </Pressable>;
      })}
    </View>
    <Label size={13} tone="muted">换页和筛选保留已选账号。</Label>
  </Card>;
}

const styles = StyleSheet.create({
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  bulk: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: '2%', rowGap: 8 },
  tile: { minHeight: 68, borderWidth: 1, borderRadius: 8, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  tileText: { flex: 1, minWidth: 0, gap: 4 },
  checkbox: { width: 18, height: 18, borderWidth: 1, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
});
