import type { ProviderModels } from '@magpie-mobile/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import type { RunAction } from '../screenProps';
import { Button, Field, Label, Sheet } from '../ui';
import { ChoiceRow } from './ScreenModelPicker';

const modeLabels = {
  all: '供应商目录', picked: '仅选中的模型', best: '系列最新', free: '仅免费模型', none: '仅用量',
};
const sorted = (ids: string[]) => [...ids].sort();
const pageSize = 40;

export function AccountModelsSheet({ providerId, accountPin, name, run, onClose }: {
  providerId: string; accountPin?: string; name: string; run: RunAction; onClose: () => void;
}) {
  const [saved, setSaved] = useState<ProviderModels>();
  const [mode, setMode] = useState<ProviderModels['mode']>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(pageSize);
  const [choosingMode, setChoosingMode] = useState(false);
  const [pending, setPending] = useState<'load' | 'save'>();
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const locked = useRef(false);
  const mounted = useRef(false);

  const perform = useCallback(async (kind: 'load' | 'save', action: () => Promise<ProviderModels | undefined>) => {
    if (locked.current) return;
    locked.current = true;
    setPending(kind);
    setProblem('');
    setNotice('');
    try {
      const value = await action();
      if (!value) throw new Error('Mac 未返回模型范围，请确认移动桥接版本。');
      if (!mounted.current) return;
      setSaved(value);
      setMode(value.mode);
      setSelected(value.selected);
      if (kind === 'save') setNotice('模型范围已保存到 Mac。');
    } catch (error) {
      if (mounted.current) setProblem(error instanceof Error ? error.message : 'Mac 未确认模型范围。');
    } finally {
      locked.current = false;
      if (mounted.current) setPending(undefined);
    }
  }, []);
  const load = useCallback(() => perform('load', async () =>
    (await run('provider.models.get', { providerId, accountPin })).providerModels), [accountPin, perform, providerId, run]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  const chosen = mode === 'picked' ? selected : [];
  const enabled = mode === 'picked' ? chosen : mode === 'none' ? [] : saved?.options.filter(item => item.enabled).map(item => item.id) ?? [];
  const dirty = saved && (saved.mode !== mode || JSON.stringify(sorted(saved.selected)) !== JSON.stringify(sorted(chosen)));
  const search = query.trim().toLowerCase();
  const filtered = saved?.options.filter(item => !search || [item.id, item.name].some(value => value.toLowerCase().includes(search))) ?? [];
  const modes = accountPin ? ['all', 'picked'] as const : ['all', 'picked', 'best', 'free', 'none'] as const;
  const label = (value: ProviderModels['mode']) => accountPin && value === 'all' ? '全部模型' : modeLabels[value];

  function save() {
    if (!saved || !dirty || locked.current) return;
    const submit = () => void perform('save', async () => (await run('provider.models.set', {
      providerId, accountPin, revision: saved.revision, mode, selected: chosen,
    })).providerModels);
    if (mode !== 'none') { submit(); return; }
    Alert.alert('切换为仅用量', '该供应商的所有模型将停止接收路由请求，额度和用量仍可查看。', [
      { text: '取消', style: 'cancel' },
      { text: '确认切换', style: 'destructive', onPress: submit },
    ]);
  }

  return <Sheet title={accountPin ? '可用模型' : '管理模型'} onClose={() => { if (!locked.current) onClose(); }}
    footer={saved && <Button testID="accounts-models-save" label={pending === 'save' ? '正在保存…' : '保存模型范围'}
      disabled={Boolean(pending || !dirty || mode === 'picked' && (!chosen.length || chosen.length > 1000))} onPress={save} />}>
    <Label weight="medium">{name}</Label>
    {pending === 'load' && <Label tone="muted">正在从 Mac 读取模型…</Label>}
    {(problem || notice) && <View accessibilityLiveRegion="polite">
      <Label tone={problem ? 'danger' : 'success'}>{problem || notice}</Label>
    </View>}
    {problem && <Button label={dirty ? '重新读取 Mac 设置并重置草稿' : '重新读取模型'} variant="secondary"
      disabled={Boolean(pending)} onPress={() => void load()} />}
    {saved && <>
      <ChoiceRow label="模型范围" caption={label(mode)} disclosure testID="accounts-models-mode"
        disabled={Boolean(pending)} onPress={() => setChoosingMode(value => !value)} />
      {choosingMode && modes.map(value => <ChoiceRow key={value} label={label(value)} selected={mode === value}
        disabled={Boolean(pending)} testID={'accounts-models-mode-' + value} onPress={() => {
          if (value === 'picked' && !selected.length) setSelected(saved.options.filter(item => item.enabled).map(item => item.id));
          setMode(value);
          setNotice('');
          setChoosingMode(false);
        }} />)}
      {mode === 'picked' && <Label tone="muted" size={13}>{chosen.length ? `已选 ${chosen.length} 个模型` : '请选择至少一个模型。'}</Label>}
      <Field label="搜索模型" placeholder="名称或模型 ID" value={query} onChangeText={value => { setQuery(value); setShown(pageSize); }} />
      {!filtered.length && <Label tone="muted" size={13}>{search ? '没有匹配的模型。' : '暂无可选模型。'}</Label>}
      {filtered.slice(0, shown).map(item => <ChoiceRow key={item.id} label={item.name}
        caption={item.name !== item.id ? item.id : undefined} selected={enabled.includes(item.id)} disabled={Boolean(pending)}
        testID={'accounts-model-' + item.id} onPress={() => {
          setNotice('');
          setMode('picked');
          setSelected(enabled.includes(item.id) ? enabled.filter(id => id !== item.id) : [...enabled, item.id]);
        }} />)}
      {filtered.length > shown && <Button label="加载更多模型" variant="secondary" onPress={() => setShown(value => value + pageSize)} />}
    </>}
  </Sheet>;
}
