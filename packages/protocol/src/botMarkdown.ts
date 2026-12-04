export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'strike'; children: InlineNode[] }
  | { type: 'code'; value: string }
  | { type: 'link'; label: InlineNode[]; url: string };

export type TableAlign = 'left' | 'center' | 'right';

export type ListItemNode = {
  inlines: InlineNode[];
  children: BlockNode[];
};

export type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; inlines: InlineNode[] }
  | { type: 'paragraph'; inlines: InlineNode[] }
  | { type: 'code'; lang: string; content: string; closed: boolean }
  | { type: 'blockquote'; blocks: BlockNode[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItemNode[] }
  | { type: 'table'; headers: InlineNode[][]; alignments: TableAlign[]; rows: InlineNode[][][] }
  | { type: 'hr' };

const SAFE_URL = /^https?:\/\/[^\s)]+$/i;

export function isSafeMarkdownUrl(url: string): boolean {
  return SAFE_URL.test(url.trim());
}

export function parseInlines(input: string, depth = 0): InlineNode[] {
  if (!input) return [];
  if (depth > 4) return [{ type: 'text', value: input }];
  const nodes: InlineNode[] = [];
  let textBuf = '';
  let i = 0;

  const flush = () => {
    if (textBuf) {
      nodes.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const ch = input[i]!;

    // Escaped punctuation
    if (ch === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!~|]/.test(input[i + 1]!)) {
      textBuf += input[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code: `code`
    if (ch === '`') {
      let tickLen = 1;
      while (input[i + tickLen] === '`') tickLen++;
      const delim = '`'.repeat(tickLen);
      const close = input.indexOf(delim, i + tickLen);
      if (close !== -1) {
        const rawCode = input.slice(i + tickLen, close);
        flush();
        nodes.push({ type: 'code', value: rawCode.replace(/^ (.+) $/, '$1') });
        i = close + tickLen;
        continue;
      }
    }

    // Link: [label](url)
    if (ch === '[') {
      const closeBracket = findMatchingBracket(input, i);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(input, closeBracket + 1);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const url = input.slice(closeBracket + 2, closeParen).trim();
          if (label && isSafeMarkdownUrl(url)) {
            flush();
            nodes.push({ type: 'link', label: parseInlines(label, depth + 1), url });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Bold: **text** or __text__
    if ((ch === '*' && input[i + 1] === '*') || (ch === '_' && input[i + 1] === '_' && isDelimiterBoundary(input, i - 1))) {
      const delim = ch + ch;
      const close = findClosingDelimiter(input, i + 2, delim, ch === '_');
      if (close !== -1 && close > i + 2) {
        flush();
        nodes.push({ type: 'bold', children: parseInlines(input.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (ch === '~' && input[i + 1] === '~') {
      const close = input.indexOf('~~', i + 2);
      if (close !== -1 && close > i + 2) {
        flush();
        nodes.push({ type: 'strike', children: parseInlines(input.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Italic: *text* (avoid swallowing snake_case identifiers like read_quotas)
    if (ch === '*' && input[i + 1] !== '*' && input[i + 1] !== ' ') {
      const close = findSingleStarClose(input, i + 1);
      if (close !== -1 && close > i + 1) {
        flush();
        nodes.push({ type: 'italic', children: parseInlines(input.slice(i + 1, close), depth + 1) });
        i = close + 1;
        continue;
      }
    }

    textBuf += ch;
    i++;
  }

  flush();
  return nodes;
}

function isDelimiterBoundary(input: string, index: number): boolean {
  if (index < 0 || index >= input.length) return true;
  return !/[A-Za-z0-9]/.test(input[index]!);
}

function findClosingDelimiter(input: string, start: number, delim: string, requireEndBoundary: boolean): number {
  let idx = input.indexOf(delim, start);
  while (idx !== -1) {
    if (input[idx - 1] !== ' ' && (!requireEndBoundary || isDelimiterBoundary(input, idx + delim.length))) {
      return idx;
    }
    idx = input.indexOf(delim, idx + 1);
  }
  return -1;
}

function findSingleStarClose(input: string, start: number): number {
  for (let i = start; i < input.length; i++) {
    if (input[i] === '\\') { i++; continue; }
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end !== -1) { i = end; continue; }
    }
    if (input[i] === '*' && input[i + 1] !== '*' && input[i - 1] !== '*' && input[i - 1] !== ' ') {
      return i;
    }
  }
  return -1;
}

function findMatchingBracket(input: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < input.length; i++) {
    if (input[i] === '\\') { i++; continue; }
    if (input[i] === '[') depth++;
    else if (input[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(input: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < input.length; i++) {
    if (input[i] === '\\') { i++; continue; }
    if (input[i] === '(') depth++;
    else if (input[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const HR_RE = /^ {0,3}(?:[-*_]\s*){3,}$/;
const UL_RE = /^(\s*)[-*+•]\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let buf = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') { buf += '|'; i++; continue; }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  cells.push(buf.trim());
  return cells;
}

function parseTableAlignments(line: string): TableAlign[] {
  return splitTableCells(line).map(cell => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index]!;
  const sep = lines[index + 1]!;
  if (!header.includes('|') || !TABLE_SEP_RE.test(sep)) return false;
  return splitTableCells(header).length >= 2 && splitTableCells(sep).length >= 2;
}

function isBlockBoundary(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.trim()) return true;
  if (FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (UL_RE.test(line) || OL_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

export function parseMarkdown(source: string): BlockNode[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (streaming-safe for unclosed fences)
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const fenceChar = marker[0]!;
      const fenceLen = marker.length;
      const lang = fenceMatch[2]!.trim().split(/\s+/)[0] ?? '';
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      let closed = false;
      i++;
      while (i < lines.length) {
        if (closeRe.test(lines[i]!)) {
          closed = true;
          i++;
          break;
        }
        codeLines.push(lines[i]!);
        i++;
      }
      blocks.push({ type: 'code', lang, content: codeLines.join('\n'), closed });
      continue;
    }

    // Heading
    const headingMatch = HEADING_RE.exec(line.trim());
    if (headingMatch) {
      const rawLevel = headingMatch[1]!.length;
      const level = (rawLevel <= 4 ? rawLevel : 4) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, inlines: parseInlines(headingMatch[2]!) });
      i++;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // GFM Table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableCells(lines[i]!);
      const alignments = parseTableAlignments(lines[i + 1]!);
      const colCount = headerCells.length;
      const headers = headerCells.map(cell => parseInlines(cell));
      const rows: InlineNode[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (!rowLine.trim() || !rowLine.includes('|')) break;
        const cells = splitTableCells(rowLine);
        const padded = Array.from({ length: colCount }, (_, col) => parseInlines(cells[col] ?? ''));
        rows.push(padded);
        i++;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n')) });
      continue;
    }

    // List (unordered or ordered, supporting 1 level of nested sub-items)
    const ulFirst = UL_RE.exec(line);
    const olFirst = !ulFirst ? OL_RE.exec(line) : null;
    if (ulFirst || olFirst) {
      const ordered = Boolean(olFirst);
      const baseIndent = (ulFirst ? ulFirst[1]! : olFirst![1]!).length;
      const start = olFirst ? Math.max(1, Number(olFirst[2]!) || 1) : 1;
      const items: ListItemNode[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        if (!cur.trim()) {
          // Stop list if next non-empty line is not a list item of same type
          const next = lines[i + 1];
          if (!next || (!UL_RE.test(next) && !OL_RE.test(next))) break;
          i++;
          continue;
        }
        const mUl = UL_RE.exec(cur);
        const mOl = !mUl ? OL_RE.exec(cur) : null;
        if (!mUl && !mOl) break;
        const indent = (mUl ? mUl[1]! : mOl![1]!).length;
        if (indent < baseIndent) break;
        if (indent > baseIndent && items.length > 0) {
          // Gather nested list lines
          const subLines: string[] = [];
          while (i < lines.length) {
            const sub = lines[i]!;
            const sUl = UL_RE.exec(sub);
            const sOl = !sUl ? OL_RE.exec(sub) : null;
            if (!sub.trim()) break;
            if ((sUl && sUl[1]!.length > baseIndent) || (sOl && sOl[1]!.length > baseIndent)) {
              subLines.push(sub.slice(Math.min(indent, sub.length)));
              i++;
            } else {
              break;
            }
          }
          if (subLines.length > 0) {
            items[items.length - 1]!.children.push(...parseMarkdown(subLines.join('\n')));
          }
          continue;
        }
        if ((ordered && !mOl) || (!ordered && !mUl)) break;
        let text = mUl ? mUl[2]! : mOl![3]!;
        i++;
        // Continuation lines indented under this list item
        while (i < lines.length) {
          const cont = lines[i]!;
          if (!cont.trim() || UL_RE.test(cont) || OL_RE.test(cont) || isBlockBoundary(lines, i)) break;
          text += ` ${cont.trim()}`;
          i++;
        }
        items.push({ inlines: parseInlines(text), children: [] });
      }
      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push({ type: 'paragraph', inlines: parseInlines(paraLines.join('\n')) });
  }

  return blocks;
}
