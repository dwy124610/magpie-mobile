import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { TextStyle } from 'react-native';
import { setStringAsync } from 'expo-clipboard';
import { Icon } from '../icons';
import { usePalette } from '../ui';
import type { Palette } from '../ui';
import { isSafeMarkdownUrl, parseMarkdown } from '@magpie-mobile/protocol';
import type { BlockNode, InlineNode } from '@magpie-mobile/protocol';

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

/** Throttle high-frequency streaming updates (~50ms) so React Native stays 60fps. */
function useThrottledText(content: string, streaming: boolean): string {
  const [rendered, setRendered] = useState(content);
  const lastAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!streaming) {
      clearTimeout(timer.current);
      setRendered(content);
      return;
    }
    const elapsed = Date.now() - lastAt.current;
    if (elapsed >= 50) {
      lastAt.current = Date.now();
      setRendered(content);
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      lastAt.current = Date.now();
      setRendered(content);
    }, 50 - elapsed);
    return () => clearTimeout(timer.current);
  }, [content, streaming]);

  useEffect(() => () => clearTimeout(timer.current), []);
  return streaming ? rendered : content;
}

export const MarkdownView = memo(function MarkdownView({
  content,
  compact = false,
  streaming = false,
  tone = 'text',
}: {
  content: string;
  compact?: boolean;
  streaming?: boolean;
  tone?: 'text' | 'muted' | 'danger';
}) {
  const p = usePalette();
  const throttled = useThrottledText(content, streaming);
  const blocks = useMemo(() => parseMarkdown(throttled), [throttled]);

  if (!blocks.length) return null;

  return (
    <View style={[styles.root, compact && styles.rootCompact]}>
      {blocks.map((block, index) => (
        <BlockRenderer
          key={`${block.type}-${index}`}
          block={block}
          palette={p}
          compact={compact}
          tone={tone}
          showCursor={streaming && index === blocks.length - 1}
        />
      ))}
    </View>
  );
});

function renderInlineNodes(
  nodes: InlineNode[],
  p: Palette,
  base: TextStyle,
  compact: boolean,
  keyPrefix: string,
): React.ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return node.value;
      case 'bold':
        return (
          <Text key={key} style={[base, styles.bold]}>
            {renderInlineNodes(node.children, p, { ...base, fontWeight: '700' }, compact, key)}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} style={[base, styles.italic]}>
            {renderInlineNodes(node.children, p, { ...base, fontStyle: 'italic' }, compact, key)}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={[base, styles.strike]}>
            {renderInlineNodes(node.children, p, { ...base, textDecorationLine: 'line-through' }, compact, key)}
          </Text>
        );
      case 'code':
        return (
          <Text
            key={key}
            style={[
              styles.inlineCode,
              {
                fontFamily: MONO,
                fontSize: compact ? 12 : 13.5,
                color: p.primary,
                backgroundColor: p.primarySoft,
              },
            ]}
          >
            {` ${node.value} `}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={key}
            accessibilityRole="link"
            style={[base, { color: p.primary, textDecorationLine: 'underline' }]}
            onPress={() => {
              if (isSafeMarkdownUrl(node.url)) void Linking.openURL(node.url).catch(() => {});
            }}
          >
            {renderInlineNodes(node.label, p, { ...base, color: p.primary }, compact, key)}
          </Text>
        );
    }
  });
}

const CodeBlockView = memo(function CodeBlockView({
  lang,
  content,
  palette: p,
  compact,
}: {
  lang: string;
  content: string;
  palette: Palette;
  compact: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = () => {
    void setStringAsync(content).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    }, () => {});
  };

  return (
    <View style={[styles.codeWrap, { backgroundColor: p.soft, borderColor: p.border }]}>
      <View style={[styles.codeHead, { borderBottomColor: p.border }]}>
        <Text style={[styles.codeLang, { color: p.muted }]}>{lang || '代码'}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制代码"
          hitSlop={8}
          onPress={copy}
          style={({ pressed }) => [styles.codeCopy, { opacity: pressed ? 0.65 : 1 }]}
        >
          <Icon name={copied ? 'check' : 'list'} size={12} color={copied ? p.success : p.muted} />
          <Text style={[styles.codeCopyLabel, { color: copied ? p.success : p.muted }]}>
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeBody}>
        <Text
          selectable
          style={{
            fontFamily: MONO,
            fontSize: compact ? 12 : 13,
            lineHeight: compact ? 18 : 20,
            color: p.text,
          }}
        >
          {content}
        </Text>
      </ScrollView>
    </View>
  );
});

function inlinePlainText(nodes: InlineNode[]): string {
  return nodes.map(node => {
    switch (node.type) {
      case 'text':
      case 'code':
        return node.value;
      case 'link':
        return inlinePlainText(node.label);
      case 'bold':
      case 'italic':
      case 'strike':
        return inlinePlainText(node.children);
    }
  }).join('');
}

function visualUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units += code > 0x2e7f ? 1.85 : 1;
  }
  return units;
}

const TableBlockView = memo(function TableBlockView({
  block,
  palette: p,
  compact,
  color,
}: {
  block: Extract<BlockNode, { type: 'table' }>;
  palette: Palette;
  compact: boolean;
  color: string;
}) {
  const [containerWidth, setContainerWidth] = useState(0);
  const colCount = Math.max(block.headers.length, ...block.rows.map(row => row.length));

  const naturalWidths = useMemo(() => {
    const unitPx = compact ? 7.4 : 8.2;
    const minW = compact ? 64 : 76;
    const maxW = compact ? 185 : 225;
    const widths: number[] = [];
    for (let col = 0; col < colCount; col++) {
      let maxUnits = visualUnits(inlinePlainText(block.headers[col] ?? []));
      for (const row of block.rows) {
        const u = visualUnits(inlinePlainText(row[col] ?? []));
        if (u > maxUnits) maxUnits = u;
      }
      widths.push(Math.max(minW, Math.min(maxW, Math.ceil(maxUnits * unitPx) + 22)));
    }
    return widths;
  }, [block.headers, block.rows, colCount, compact]);

  const colWidths = useMemo(() => {
    const inner = containerWidth > 2 ? containerWidth - 2 : 0;
    const total = naturalWidths.reduce((sum, w) => sum + w, 0);
    if (!inner || !total || total >= inner) return naturalWidths;
    const scale = inner / total;
    const scaled = naturalWidths.map(w => Math.floor(w * scale));
    const remainder = inner - scaled.reduce((sum, w) => sum + w, 0);
    if (scaled.length > 0) scaled[scaled.length - 1] = scaled[scaled.length - 1]! + remainder;
    return scaled;
  }, [containerWidth, naturalWidths]);

  const cellStyle: TextStyle = {
    color,
    fontSize: compact ? 12 : 13,
    lineHeight: compact ? 18 : 20,
  };
  const headStyle: TextStyle = {
    color: p.text,
    fontSize: compact ? 12 : 13,
    lineHeight: compact ? 18 : 20,
    fontWeight: '700',
  };

  return (
    <View
      onLayout={e => {
        const width = Math.floor(e.nativeEvent.layout.width);
        if (width > 0 && width !== containerWidth) setContainerWidth(width);
      }}
      style={[styles.tableOuter, { borderColor: p.border, backgroundColor: p.surface }]}
    >
      <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false}>
        <View>
          <View style={[styles.tableRow, { backgroundColor: p.soft, borderBottomColor: p.border }]}>
            {Array.from({ length: colCount }, (_, col) => (
              <View
                key={`th-${col}`}
                style={[
                  styles.tableCell,
                  { width: colWidths[col] },
                  col > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: p.border },
                ]}
              >
                <Text selectable style={[headStyle, { textAlign: block.alignments[col] ?? 'left' }]}>
                  {renderInlineNodes(block.headers[col] ?? [], p, headStyle, true, `th-${col}`)}
                </Text>
              </View>
            ))}
          </View>
          {block.rows.map((row, rIdx) => (
            <View
              key={`tr-${rIdx}`}
              style={[
                styles.tableRow,
                { backgroundColor: p.surface, borderBottomColor: p.border },
                rIdx === block.rows.length - 1 && styles.tableLastRow,
              ]}
            >
              {Array.from({ length: colCount }, (_, col) => (
                <View
                  key={`td-${col}`}
                  style={[
                    styles.tableCell,
                    { width: colWidths[col] },
                    col > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: p.border },
                  ]}
                >
                  <Text selectable style={[cellStyle, { textAlign: block.alignments[col] ?? 'left' }]}>
                    {renderInlineNodes(row[col] ?? [], p, cellStyle, true, `td-${rIdx}-${col}`)}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
});

const BlockRenderer = memo(function BlockRenderer({
  block,
  palette: p,
  compact,
  tone,
  showCursor,
}: {
  block: BlockNode;
  palette: Palette;
  compact: boolean;
  tone: 'text' | 'muted' | 'danger';
  showCursor: boolean;
}) {
  const color = tone === 'danger' ? p.danger : compact || tone === 'muted' ? p.muted : p.text;
  const bodyStyle: TextStyle = {
    color,
    fontSize: compact ? 13 : 15,
    lineHeight: compact ? 20 : 24,
  };
  const cursor = showCursor ? <Text style={{ color: p.primary, fontWeight: '700' }}> ▍</Text> : null;

  switch (block.type) {
    case 'heading': {
      const sizes = compact ? [14.5, 14, 13.5, 13] : [19, 17, 15.5, 15];
      const lines = compact ? [21, 20, 20, 19] : [27, 25, 23, 22];
      const headingStyle: TextStyle = {
        color: compact ? p.muted : p.text,
        fontSize: sizes[block.level - 1]!,
        lineHeight: lines[block.level - 1]!,
        fontWeight: '700',
      };
      return (
        <Text selectable style={[headingStyle, styles.heading]}>
          {renderInlineNodes(block.inlines, p, headingStyle, compact, 'h')}
          {cursor}
        </Text>
      );
    }

    case 'paragraph':
      return (
        <Text selectable style={bodyStyle}>
          {renderInlineNodes(block.inlines, p, bodyStyle, compact, 'p')}
          {cursor}
        </Text>
      );

    case 'code':
      return <CodeBlockView lang={block.lang} content={block.content} palette={p} compact={compact} />;

    case 'hr':
      return <View style={[styles.hr, { backgroundColor: p.border }]} />;

    case 'blockquote':
      return (
        <View style={[styles.quote, { borderLeftColor: compact ? p.border : p.primary, backgroundColor: compact ? 'transparent' : p.soft }]}>
          {block.blocks.map((child, idx) => (
            <BlockRenderer
              key={`q-${idx}`}
              block={child}
              palette={p}
              compact={compact}
              tone="muted"
              showCursor={showCursor && idx === block.blocks.length - 1}
            />
          ))}
        </View>
      );

    case 'list':
      return (
        <View style={[styles.list, compact && styles.listCompact]}>
          {block.items.map((item, idx) => {
            const isLast = idx === block.items.length - 1;
            const bullet = block.ordered ? `${block.start + idx}.` : '•';
            return (
              <View key={`li-${idx}`} style={styles.listItem}>
                <Text style={[bodyStyle, styles.bullet, { color: compact ? p.muted : p.primary }]}>{bullet}</Text>
                <View style={styles.listContent}>
                  <Text selectable style={bodyStyle}>
                    {renderInlineNodes(item.inlines, p, bodyStyle, compact, `li-${idx}`)}
                    {showCursor && isLast && item.children.length === 0 ? cursor : null}
                  </Text>
                  {item.children.map((sub, subIdx) => (
                    <BlockRenderer
                      key={`sub-${subIdx}`}
                      block={sub}
                      palette={p}
                      compact={compact}
                      tone={tone}
                      showCursor={showCursor && isLast && subIdx === item.children.length - 1}
                    />
                  ))}
                </View>
              </View>
            );
          })}
        </View>
      );

    case 'table':
      return <TableBlockView block={block} palette={p} compact={compact} color={color} />;
  }
});

const styles = StyleSheet.create({
  root: { gap: 8 },
  rootCompact: { gap: 5 },
  heading: { marginTop: 2 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  inlineCode: { borderRadius: 5, overflow: 'hidden' },
  codeWrap: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  codeHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: { fontSize: 12, fontWeight: '600' },
  codeCopy: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2, paddingHorizontal: 4 },
  codeCopyLabel: { fontSize: 12, fontWeight: '500' },
  codeBody: { paddingHorizontal: 12, paddingVertical: 10 },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  quote: { borderLeftWidth: 3, borderRadius: 6, paddingLeft: 11, paddingRight: 8, paddingVertical: 6, gap: 4 },
  list: { gap: 5 },
  listCompact: { gap: 3 },
  listItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  bullet: { minWidth: 16, fontWeight: '600', textAlign: 'right' },
  listContent: { flex: 1, minWidth: 0, gap: 4 },
  tableOuter: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableLastRow: { borderBottomWidth: 0 },
  tableCell: { paddingHorizontal: 10, paddingVertical: 8, justifyContent: 'center' },
});
