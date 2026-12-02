import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button, Field, Label, usePalette } from '../ui';

interface ChoiceRowProps {
  label: string;
  caption?: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  disclosure?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}

export function ChoiceRow({ label, caption, onPress, selected, disabled, disclosure, testID, accessibilityLabel }: ChoiceRowProps) {
  const p = usePalette();
  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? (caption ? `${label}，${caption}` : label)}
    accessibilityState={{ disabled, selected }}
    disabled={disabled}
    onPress={onPress}
    testID={testID}
    style={({ pressed }) => [styles.choice, {
      backgroundColor: selected ? p.primarySoft : p.soft,
      borderColor: selected ? p.primary : p.border,
      opacity: disabled ? 0.55 : pressed ? 0.7 : 1,
    }]}
  >
    <View style={styles.copy}>
      <Label weight="medium" tone={selected ? 'primary' : 'text'}>{label}</Label>
      {!!caption && <Label size={12} tone="muted">{caption}</Label>}
    </View>
    {(selected || disclosure) && <Text accessible={false} style={[styles.indicator, { color: selected ? p.primary : p.muted }]}>
      {selected ? '✓' : '›'}
    </Text>}
  </Pressable>;
}

interface ProviderLabel { providerId: string; providerName: string }

/** Model identifiers in the catalog are namespaced providerId/model. */
export function knownModelProvider(model: string, providerIds: readonly string[]) {
  return providerIds.reduce<string | undefined>((best, id) => (
    model.startsWith(`${id}/`) && (!best || id.length > best.length) ? id : best
  ), undefined);
}

const PAGE_SIZE = 60;

export function ModelChoices({ models, providers, selected, special, disabled, testID, onSelect }: {
  models: readonly string[];
  providers: readonly ProviderLabel[];
  selected?: string;
  special?: { model: string; label: string };
  disabled?: boolean;
  testID: string;
  onSelect: (model: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const results = useMemo(() => {
    const names = new Map(providers.map(({ providerId, providerName }) => [providerId, providerName || providerId]));
    const ids = [...names.keys()];
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...new Set(models)].filter(model => model && model !== 'same').flatMap(model => {
      const slash = model.indexOf('/');
      const provider = knownModelProvider(model, ids) ?? (slash > 0 ? model.slice(0, slash) : '');
      const title = names.get(provider) ?? (provider || '其他模型');
      const haystack = `${model} ${title}`.toLowerCase();
      return terms.every(term => haystack.includes(term)) ? [{ provider, title, model }] : [];
    });
  }, [models, providers, query]);
  const groups = new Map<string, { title: string; models: string[] }>();
  for (const result of results.slice(0, limit)) {
    const group = groups.get(result.provider);
    if (group) group.models.push(result.model);
    else groups.set(result.provider, { title: result.title, models: [result.model] });
  }
  return <>
    <Field label="搜索模型" value={query} onChangeText={text => { setQuery(text); setLimit(PAGE_SIZE); }}
      placeholder="供应商或模型 ID" testID={`${testID}-search`} />
    {special && <ChoiceRow label={special.label} selected={selected === special.model} disabled={disabled}
      onPress={() => onSelect(special.model)} testID={`${testID}-default`} />}
    {groups.size === 0 && <Label tone="muted">{query.trim() ? '没有匹配的模型。' : '暂无可选模型。'}</Label>}
    {[...groups].map(([id, group]) => <View key={id} style={styles.provider}>
      <Label tone="muted" size={12} weight="medium">{group.title}</Label>
      {group.models.map(model => <ChoiceRow key={model} label={model} selected={selected === model} disabled={disabled}
        testID={`${testID}-choice-${model}`} onPress={() => onSelect(model)} />)}
    </View>)}
    {results.length > limit && <Button variant="secondary" label="显示更多模型" testID={`${testID}-more`}
      onPress={() => setLimit(previous => previous + PAGE_SIZE)} />}
  </>;
}

const styles = StyleSheet.create({
  choice: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    minHeight: Platform.OS === 'android' ? 48 : 44, paddingHorizontal: 10, paddingVertical: 8,
    borderWidth: 1, borderRadius: 8,
  },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  indicator: { fontSize: 16 },
  provider: { gap: 6 },
});
