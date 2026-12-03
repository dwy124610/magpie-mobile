import { Buffer } from 'node:buffer';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { MagpieStateSnapshot, UsageAggregateBucket, UsageDay } from '@magpie-mobile/protocol';
import { HostError } from '../hostContract';
import { agentIdOf, agentName, count, iso, number, ref, row, str, sumCounts, sumValues } from './collectSafe';

export function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function datesEnding(now: Date, days: number): string[] {
  return Array.from({ length: days }, (_, i) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + i + 1, 12)));
}

type Totals = Omit<UsageAggregateBucket, 'byAgent' | 'byModel'> & { costComplete: boolean };
type Ranking = Pick<Totals, 'calls' | 'costUsd' | 'costComplete'> & { tokens: number };
const zeroTotals = (): Totals => ({ calls: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, costComplete: true });
function totalInto(bucket: Totals, item: Totals) {
  bucket.calls = sumCounts(bucket.calls, item.calls);
  bucket.errors = sumCounts(bucket.errors, item.errors);
  bucket.inputTokens = sumCounts(bucket.inputTokens, item.inputTokens);
  bucket.outputTokens = sumCounts(bucket.outputTokens, item.outputTokens);
  bucket.cacheReadTokens = sumCounts(bucket.cacheReadTokens, item.cacheReadTokens);
  bucket.costUsd = sumValues(bucket.costUsd, item.costUsd);
  bucket.costComplete &&= item.costComplete;
}
function rankInto(rank: Map<string, Ranking>, id: string, item: Ranking) {
  const prev = rank.get(id);
  rank.set(id, prev ? {
    calls: sumCounts(prev.calls, item.calls), tokens: sumCounts(prev.tokens, item.tokens),
    costUsd: sumValues(prev.costUsd, item.costUsd), costComplete: prev.costComplete && item.costComplete,
  } : { ...item });
}
function rankOrder([a, x]: [string, Ranking], [b, y]: [string, Ranking]): number {
  return y.tokens - x.tokens || y.calls - x.calls || a.localeCompare(b);
}
class Bucket {
  readonly totals = zeroTotals();
  readonly models = new Map<string, Ranking>();
  readonly agents = new Map<string, Ranking>();

  add(item: Totals, model: string, agent: string) {
    totalInto(this.totals, item);
    const rank = { calls: item.calls, tokens: sumCounts(item.inputTokens, item.outputTokens), costUsd: item.costUsd, costComplete: item.costComplete };
    rankInto(this.models, model, rank);
    rankInto(this.agents, agent, rank);
  }

  merge(other: Bucket) {
    totalInto(this.totals, other.totals);
    for (const [key, item] of other.models) rankInto(this.models, key, item);
    for (const [key, item] of other.agents) rankInto(this.agents, key, item);
  }

  values(): UsageAggregateBucket {
    return {
      ...this.totals,
      byModel: [...this.models.entries()].sort(rankOrder).map(([model, item]) => ({ model, ...item })),
      byAgent: [...this.agents.entries()].sort(rankOrder).map(([agent, item]) => ({ agent, name: agentName(agent), ...item })),
    };
  }
}

// usage/usage.go:Record; left as a single-file reader because synced usage and
// agent transcript rows aren't in this ledger. Costs are only those recorded in
// the JSONL (OwnCost); Magpie's effective historical price isn't stored here.
const chunkSize = 64 * 1024;
const maximumLineSize = 1024 * 1024;
export class UsageReader {
  readonly #file: string;
  readonly #days = new Map<string, Bucket>();
  #queue = Promise.resolve();
  #identity?: string;
  #offset = 0;
  #tail = Buffer.alloc(0);
  #pending = Buffer.alloc(0);
  #discardLine = false;
  #earliest = '';

  constructor(configDir: string) { this.#file = join(configDir, 'usage.jsonl'); }

  read(now: Date): Promise<MagpieStateSnapshot['usage']> {
    const run = this.#queue.then(() => this.#read(now));
    // Serialize the cursor and buckets; a failed caller still receives the error.
    this.#queue = run.then(() => {}, () => {});
    return run;
  }

  #clear(identity?: string) {
    this.#identity = identity;
    this.#offset = 0;
    this.#tail = Buffer.alloc(0);
    this.#pending = Buffer.alloc(0);
    this.#discardLine = false;
    this.#days.clear();
  }

  async #read(now: Date): Promise<MagpieStateSnapshot['usage']> {
    const dates = datesEnding(now, 30);
    const earliest = dates[0]!;
    if (earliest < this.#earliest) this.#clear(); // calendar/timezone moved backwards
    this.#earliest = earliest;
    try { await this.#update(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HostError('HOST_ERROR', '无法读取本机 Magpie 用量记录');
      this.#clear();
    }
    for (const date of this.#days.keys()) if (date < earliest) this.#days.delete(date);
    const period = (range: string[]): UsageAggregateBucket & { dailyBars: UsageDay[] } => {
      const combined = new Bucket();
      const dailyBars = range.map((date) => {
        const day = this.#days.get(date);
        if (day) combined.merge(day);
        return { date, ...(day?.values() ?? { ...zeroTotals(), byModel: [], byAgent: [] }) };
      });
      return { ...combined.values(), dailyBars };
    };
    return { today: (this.#days.get(localDate(now)) ?? new Bucket()).values(), '7d': period(dates.slice(-7)), '30d': period(dates) };
  }

  async #update() {
    const file = await open(this.#file, 'r');
    try {
      const s = await file.stat();
      const identity = `${s.dev}:${s.ino}`;
      if (this.#identity !== identity || s.size < this.#offset) this.#clear(identity);
      if (this.#tail.length) {
        // Detect copy-truncate followed by an append even if no poll saw the smaller file.
        const tail = Buffer.allocUnsafe(this.#tail.length);
        const { bytesRead } = await file.read(tail, 0, tail.length, this.#offset - tail.length);
        if (bytesRead !== tail.length || !tail.equals(this.#tail)) this.#clear(identity);
      }
      if (this.#offset === s.size) return;
      const block = Buffer.allocUnsafe(chunkSize);
      while (this.#offset < s.size) {
        const { bytesRead } = await file.read(block, 0, Math.min(block.length, s.size - this.#offset), this.#offset);
        if (!bytesRead) break;
        const bytes = block.subarray(0, bytesRead);
        this.#scan(bytes);
        this.#offset += bytesRead;
        this.#tail = Buffer.concat([this.#tail, bytes.subarray(-64)]).subarray(-64);
      }
    } finally { await file.close(); }
  }

  #scan(bytes: Buffer) {
    let start = 0;
    for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, start)) {
      if (!this.#discardLine && this.#pending.length + i - start <= maximumLineSize) {
        const line = bytes.subarray(start, i);
        this.#record(this.#pending.length ? Buffer.concat([this.#pending, line]) : line);
      }
      this.#pending = Buffer.alloc(0);
      this.#discardLine = false;
      start = i + 1;
    }
    if (start < bytes.length && !this.#discardLine) {
      const rest = bytes.subarray(start);
      if (this.#pending.length + rest.length > maximumLineSize) {
        this.#pending = Buffer.alloc(0);
        this.#discardLine = true;
      } else this.#pending = Buffer.concat([this.#pending, rest]);
    }
  }

  #record(line: Buffer) {
    if (!line.length) return;
    let data: unknown;
    try { data = JSON.parse(line.toString('utf8')); }
    catch { return; } // one malformed line must not hide later complete ledger entries
    const r = row(data);
    const timestamp = iso(r.t);
    if (!timestamp || r.rejected === true || r.source === 'probe' || r.provider === 'magpie') return;
    const date = localDate(new Date(timestamp));
    if (date < this.#earliest) return;
    const cacheReadTokens = count(r.cache_read) ?? 0;
    const httpStatus = count(r.status) ?? 0;
    const canceled = httpStatus === 499 && (r.err_type === 'agent_canceled' || r.err === 'the agent canceled the request');
    const counted = r.handed_on !== true;
    const recordedCost = number(r.cost);
    const item: Totals = {
      calls: counted ? 1 : 0,
      errors: counted && !canceled && (httpStatus >= 400 || str(r.err) !== '') ? 1 : 0,
      inputTokens: sumCounts(count(r.in) ?? 0, cacheReadTokens, count(r.cache_write) ?? 0),
      outputTokens: count(r.out) ?? 0,
      cacheReadTokens,
      costUsd: recordedCost ?? 0, costComplete: recordedCost !== undefined,
    };
    const day = this.#days.get(date) ?? new Bucket();
    day.add(item, ref(r.model) ?? 'unknown', agentIdOf(r.agent));
    this.#days.set(date, day);
  }
}
