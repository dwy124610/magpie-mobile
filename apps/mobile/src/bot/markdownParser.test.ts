import { describe, expect, test } from 'bun:test';
import { isSafeMarkdownUrl, parseInlines, parseMarkdown } from './markdownParser';

describe('markdownParser', () => {
  test('parses headings, paragraphs, bold, italic, code, strike and safe links', () => {
    const md = [
      '## 今日用量概览',
      '',
      '总费用 **$1.42**，缓存命中 `68.5%`，参考 *主力号*（~~旧值~~），详情见 [文档](https://example.com/docs) 与 [非法](javascript:alert(1))。',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2 });
    const para = blocks[1];
    expect(para?.type).toBe('paragraph');
    if (para?.type === 'paragraph') {
      expect(para.inlines.some(n => n.type === 'bold')).toBe(true);
      expect(para.inlines.some(n => n.type === 'code' && n.value === '68.5%')).toBe(true);
      expect(para.inlines.some(n => n.type === 'italic')).toBe(true);
      expect(para.inlines.some(n => n.type === 'strike')).toBe(true);
      expect(para.inlines.filter(n => n.type === 'link')).toEqual([
        { type: 'link', label: [{ type: 'text', value: '文档' }], url: 'https://example.com/docs' },
      ]);
    }
    expect(isSafeMarkdownUrl('https://magpie.dwy520ryj.xin')).toBe(true);
    expect(isSafeMarkdownUrl('javascript:alert(1)')).toBe(false);
  });

  test('does not corrupt snake_case technical identifiers into italics', () => {
    const inlines = parseInlines('调用 read_quotas 和 account_pin_id 正常');
    expect(inlines).toEqual([{ type: 'text', value: '调用 read_quotas 和 account_pin_id 正常' }]);
  });

  test('parses fenced code blocks cleanly including streaming unclosed blocks', () => {
    const closed = parseMarkdown('```ts\nconst total = 42;\n```');
    expect(closed).toEqual([{ type: 'code', lang: 'ts', content: 'const total = 42;', closed: true }]);

    const streaming = parseMarkdown('```json\n{"cost": 1.2');
    expect(streaming).toEqual([{ type: 'code', lang: 'json', content: '{"cost": 1.2', closed: false }]);
  });

  test('parses GFM tables with alignments and inline formatting', () => {
    const md = [
      '| 账号 | 剩余额度 | 重置时间 |',
      '| :--- | ---: | :---: |',
      '| **主力号 A** | `42%` | 18:00 |',
      '| 备用号 B | 85% | 21:30 |',
    ].join('\n');
    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(1);
    const table = blocks[0];
    expect(table?.type).toBe('table');
    if (table?.type === 'table') {
      expect(table.alignments).toEqual(['left', 'right', 'center']);
      expect(table.headers).toHaveLength(3);
      expect(table.rows).toHaveLength(2);
      expect(table.rows[0]?.[0]).toEqual([{ type: 'bold', children: [{ type: 'text', value: '主力号 A' }] }]);
      expect(table.rows[0]?.[1]).toEqual([{ type: 'code', value: '42%' }]);
    }
  });

  test('parses nested lists, blockquotes and horizontal rules', () => {
    const md = [
      '> 优先检查冷却账号',
      '',
      '1. 检查额度',
      '   - 主力号已用 92%',
      '   - 备用号充足',
      '2. 切换策略',
      '',
      '---',
    ].join('\n');
    const blocks = parseMarkdown(md);
    expect(blocks.map(b => b.type)).toEqual(['blockquote', 'list', 'hr']);
    const list = blocks[1];
    if (list?.type === 'list') {
      expect(list.ordered).toBe(true);
      expect(list.items).toHaveLength(2);
      expect(list.items[0]?.children[0]?.type).toBe('list');
    }
  });
});
