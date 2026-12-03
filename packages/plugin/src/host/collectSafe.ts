import { HostError } from '../hostContract';

export type Row = Record<string, unknown>;
export const row = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const str = (value: unknown): string => typeof value === 'string' ? value : '';
export const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
export const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
export const percent = (value: unknown): number | undefined => number(value) === undefined ? undefined : Math.min(100, value as number);
export const sumCounts = (...values: number[]): number => Math.min(Number.MAX_SAFE_INTEGER, values.reduce((a, b) => a + b, 0));
export const sumValues = (a: number, b: number): number => Math.min(Number.MAX_VALUE, a + b);
export const unique = <T>(values: T[]): T[] => [...new Set(values)];
export const iso = (value: unknown): string | undefined => {
  const s = str(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(s) || s.startsWith('0001-')) return;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

// Only call these on fields that upstream defines as display metadata. They are
// not (and must not become) a redactor for arbitrary prompts or error bodies.
const secret = /(?:\bbearer\s|\b(?:sk[-_]|gh[pousr]_|xox[baprs]-|AIza|eyJ|AKIA)[\p{L}\d_.-]+|\b[a-f0-9]{32,}\b|(?:access.?token|api.?key|password|secret)\s*[:=])/iu;
const maskedKeyPattern = /^(?:[•*]{3,12}|[\p{L}\d_-]{2,6}(?:…|\.{3}|\*{3,})[\p{L}\d_-]{2,6})$/u;
export function isMaskedKey(value: unknown): boolean {
  return maskedKeyPattern.test(str(value).trim());
}
export function text(value: unknown, limit = 160): string | undefined {
  const s = str(value).trim();
  if (!s || s.length > limit || /[\p{Cc}\p{Cf}@\\]|:\/\/|(?:^|[\s(:])(?:~|\.\.?|[A-Za-z]:)?\/\S/u.test(s) || secret.test(s)) return;
  return s;
}
// Safe account display identifier: allows login emails/usernames and masked API keys
// (e.g. sk-ab…9f2c), while still rejecting raw keys, OAuth tokens, paths, and control chars.
export function accountIdentity(value: unknown, limit = 80): string | undefined {
  const s = str(value).trim();
  if (!s || s.length > limit || /[\p{Cc}\p{Cf}\\]|:\/\/|(?:^|[\s(:])(?:~|\.\.?|[A-Za-z]:)?\/\S/u.test(s)) return;
  if (isMaskedKey(s)) return s;
  if (secret.test(s) || /^[A-Za-z0-9_-]{28,}$/.test(s)) return;
  return s;
}
export function ref(value: unknown): string | undefined {
  const s = text(value, 512);
  if (!s || !/^[\p{L}\p{N}_.:+/-]+(?:\[1m\])?$/u.test(s) || /(?:^|\/)\.{1,2}(?:\/|$)|^[-/]|^[A-Za-z]:\//.test(s)) return;
  return s;
}
export const refs = (value: unknown): string[] => unique(array(value).flatMap((item) => ref(item) ?? []));

export function shortFolder(value: unknown): string | undefined {
  const s = str(value).trim();
  if (s.includes('://') || /[\p{Cc}\p{Cf}]/u.test(s)) return;
  const parts = s.split(/[/\\]+/).filter((part) => part && part !== '~' && part !== '.' && part !== '..' && !/^[A-Za-z]:$/.test(part));
  const tail = parts.slice(-2);
  if (tail.length && tail.every((part) => text(part, 120))) return tail.join('/');
}

const agentLabels = new Map(Object.entries({
  claude: 'Claude Code', codex: 'Codex', 'claude-desktop': 'Claude Desktop', opencode: 'OpenCode', pi: 'Pi',
  omp: 'Oh My Pi', cursor: 'Cursor', droid: 'Droid', cline: 'Cline', commandcode: 'Command Code',
  dsh: 'DeepSeek Harness', agy: 'Antigravity CLI', antigravity: 'Antigravity', grok: 'Grok Build', magpie: 'Magpie',
}));
export const agentIdOf = (value: unknown): string => {
  const id = ref(value);
  return id && !id.includes('/') ? id : 'unknown';
};
export const agentName = (id: string): string => agentLabels.get(id) ?? (id === 'unknown' ? '未知 Agent' : id);
export const serviceTier = (value: unknown): 'priority' | 'ultrafast' | undefined => value === 'priority' || value === 'ultrafast' ? value : undefined;

export function requiredArray(data: unknown, key: string, source: string): unknown[] {
  const found = row(data)[key];
  if (!Array.isArray(found)) throw new HostError('HOST_ERROR', `本机 Magpie 返回了无法读取的${source}`);
  return found;
}
