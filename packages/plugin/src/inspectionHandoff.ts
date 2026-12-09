import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { inspectionFailureSchema } from '@magpie-mobile/protocol';
import type { InspectionFailure } from '@magpie-mobile/protocol';
import { atomicWrite } from './atomic';
import { modelTraceLocal } from './modelTraceLocal';

const ticket = inspectionFailureSchema.pick({ id: true, at: true, model: true, statusCode: true, accountPin: true })
  .extend({ accountPin: z.string().regex(/^[\w-]{43}$/), nativePin: z.string().regex(/^codex\/[A-Za-z0-9_-]{1,128}$/) });
export type IncidentTicket = z.infer<typeof ticket>;
const reply = z.object({ history: z.array(inspectionFailureSchema).max(100) });

// The two plugins salt account IDs independently. Only this local authenticated handoff carries a native pin.
export function createInspectionHandoff(configDir: string) {
  const path = join(configDir, 'mobile-inspection-outbox.json');
  let pending: IncidentTicket[] = [];
  try { pending = z.array(ticket).parse(JSON.parse(readFileSync(path, 'utf8'))); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const sent = new Set<string>();
  let history: InspectionFailure[] = [];
  let running = false, next = 0;
  function save(items: IncidentTicket[]) { atomicWrite(path, JSON.stringify(items)); pending = items; }
  async function exchange() {
    running = true;
    const batch = pending.slice(0, 12);
    try {
      const result = reply.parse(await modelTraceLocal(configDir, 'mobile', { input: { op: 'guardIncidents', events: batch } }));
      history = result.history;
      const ids = new Set(batch.map(item => item.id));
      if (ids.size) save(pending.filter(item => !ids.has(item.id)));
      for (const id of ids) sent.add(id);
      while (sent.size > 512) sent.delete(sent.values().next().value!);
      next = Date.now() + (pending.length ? 0 : 5_000);
    } catch { next = Date.now() + 15_000; }
    finally { running = false; }
  }
  return (events: IncidentTicket[]) => {
    const fresh = events.filter(item => !sent.has(item.id) && !pending.some(old => old.id === item.id));
    if (fresh.length) save(pending.concat(fresh));
    if (!running && Date.now() >= next) void exchange();
    if (!pending.length) return history;
    return [...history, ...pending.filter(item => !history.some(row => row.id === item.id)).map(item => ({
      id:item.id, model:item.model, at:item.at, accountPin:item.accountPin, statusCode:item.statusCode,
      stage:'queued' as const, detail:'等待本机指纹插件接收',
    }))];
  };
}
