import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandBadge, Icon } from '../icons';
import type { IconName } from '../icons';
import { AnimatedChevron, CollapsibleSection, StaggeredItem, animateExpand, useReduceMotion } from '../motion';
import { BadgePill, Button, Field, Label, usePalette } from '../ui';
import { shortModelName } from './accountDisplay';

interface ChoiceRowProps {
  label: string;
  caption?: string;
  icon?: IconName;
  leading?: ReactNode;
  badge?: ReactNode;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  disclosure?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}

export function ChoiceRow({ label, caption, icon, leading, badge, onPress, selected, disabled, disclosure, testID, accessibilityLabel }: ChoiceRowProps) {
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
    {leading ?? (icon ? (
      <View style={[styles.iconBox, { backgroundColor: selected ? p.surface : p.surface }]}>
        <Icon name={icon} size={15} color={selected ? p.primary : p.muted} />
      </View>
    ) : null)}
    <View style={styles.copy}>
      <Label weight="medium" tone={selected ? 'primary' : 'text'} numberOfLines={2}>{label}</Label>
      {!!caption && <Label size={12} tone="muted" numberOfLines={2}>{caption}</Label>}
    </View>
    {badge}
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

const PAGE_SIZE = 120;

export function ModelChoices({ models, providers, selected, special, disabled, testID, onSelect }: {
  models: readonly string[];
  providers: readonly ProviderLabel[];
  selected?: string;
  special?: { model: string; label: string };
  disabled?: boolean;
  testID: string;
  onSelect: (model: string) => void;
}) {
  const p = usePalette();
  const reduced = useReduceMotion();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { results, selectedProvider } = useMemo(() => {
    const names = new Map(providers.map(({ providerId, providerName }) => [providerId, providerName || providerId]));
    const ids = [...names.keys()];
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const providerOf = (model: string) => {
      const slash = model.indexOf('/');
      return knownModelProvider(model, ids) ?? (slash > 0 ? model.slice(0, slash) : '');
    };
    const items = [...new Set(models)].filter(model => model && model !== 'same').flatMap(model => {
      const provider = providerOf(model);
      const title = names.get(provider) ?? (provider || '其他模型');
      const haystack = `${model} ${title}`.toLowerCase();
      return terms.every(term => haystack.includes(term)) ? [{ provider, title, model }] : [];
    });
    const selProv = selected && selected !== 'same' ? providerOf(selected) : undefined;
    return { results: items, selectedProvider: selProv };
  }, [models, providers, query, selected]);

  const groupList = useMemo(() => {
    const groups = new Map<string, { title: string; models: string[] }>();
    for (const result of results.slice(0, limit)) {
      const group = groups.get(result.provider);
      if (group) group.models.push(result.model);
      else groups.set(result.provider, { title: result.title, models: [result.model] });
    }
    return [...groups];
  }, [results, limit]);

  const [expandedProviders, setExpandedProviders] = useState<ReadonlySet<string>>(() => {
    const initial = new Set<string>();
    if (selectedProvider) initial.add(selectedProvider);
    else if (groupList[0]) initial.add(groupList[0][0]);
    return initial;
  });

  const searching = query.trim().length > 0;

  function toggleProvider(providerId: string) {
    animateExpand(reduced);
    setExpandedProviders(current => {
      const next = new Set(current);
      if (next.has(providerId)) next.delete(providerId);
      else next.add(providerId);
      return next;
    });
  }

  return <>
    <Field label="搜索模型" value={query} onChangeText={text => { setQuery(text); setLimit(PAGE_SIZE); }}
      placeholder="按供应商或模型名称搜索" testID={`${testID}-search`} />
    {special && <ChoiceRow icon="refresh" label={special.label} selected={selected === special.model} disabled={disabled}
      onPress={() => onSelect(special.model)} testID={`${testID}-default`} />}
    {groupList.length === 0 && <Label tone="muted">{searching ? '没有匹配的模型。' : '暂无可选模型。'}</Label>}
    {groupList.map(([id, group]) => {
      const expanded = searching || groupList.length === 1 || expandedProviders.has(id);
      const hasSelected = Boolean(selected && group.models.includes(selected));
      return (
        <View key={id} style={[styles.providerCard, { borderColor: hasSelected ? p.primary : p.border, backgroundColor: p.surface }]}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
            onPress={() => toggleProvider(id)} testID={`${testID}-group-${id || 'other'}`}
            style={({ pressed }) => [styles.providerHeader, { opacity: pressed ? 0.72 : 1 }]}>
            <BrandBadge id={id || group.title} label={group.title} size={28} />
            <View style={styles.copy}>
              <Label weight="bold" size={14} numberOfLines={1}>{group.title}</Label>
              <Label size={11} tone="muted">{group.models.length} 个模型{hasSelected ? ' · 当前已选' : ''}</Label>
            </View>
            {hasSelected && <BadgePill label="当前" tone="primary" />}
            <AnimatedChevron expanded={expanded} color={p.muted} />
          </Pressable>
          <CollapsibleSection expanded={expanded} style={styles.providerBody}>
            {group.models.map((model, idx) => {
              const short = shortModelName(model);
              return (
                <StaggeredItem key={model} index={idx}>
                  <ChoiceRow label={short || model} caption={short !== model ? model : undefined}
                    selected={selected === model} disabled={disabled}
                    testID={`${testID}-choice-${model}`} onPress={() => onSelect(model)} />
                </StaggeredItem>
              );
            })}
          </CollapsibleSection>
        </View>
      );
    })}
    {results.length > limit && <Button variant="secondary" label={`显示更多模型（剩余 ${results.length - limit}）`} testID={`${testID}-more`}
      onPress={() => setLimit(previous => previous + PAGE_SIZE)} />}
  </>;
}

const styles = StyleSheet.create({
  choice: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    minHeight: Platform.OS === 'android' ? 48 : 44, paddingHorizontal: 10, paddingVertical: 8,
    borderWidth: 1, borderRadius: 10,
  },
  iconBox: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  indicator: { fontSize: 16, fontWeight: '600' },
  providerCard: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  providerHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 9, minHeight: Platform.OS === 'android' ? 48 : 46 },
  providerBody: { paddingHorizontal: 10, paddingBottom: 10, gap: 6 },
});
