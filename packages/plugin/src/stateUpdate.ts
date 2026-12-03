import type { Event, MagpieStateSnapshot } from '@magpie-mobile/protocol';

type StateUpdate = Extract<Event, { method: 'state.sync' }>['params'];

/** v1 already supports patches. Send only changed sections on ordinary polls. */
export function snapshotUpdate(previous: MagpieStateSnapshot | undefined, next: MagpieStateSnapshot): StateUpdate | undefined {
  if (!previous) return { full: next, revision: next.revision };
  const patch: Record<string, unknown> = {};
  let full = false;
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    if (key === 'revision' || key === 'capturedAt') continue;
    const field = key as keyof MagpieStateSnapshot;
    if (JSON.stringify(previous[field]) === JSON.stringify(next[field])) continue;
    // JSON patches cannot delete optional top-level fields, or replace Mac identity.
    if (next[field] === undefined || field === 'macInfo' || field === 'schemaVersion') full = true;
    patch[key] = next[field];
  }
  if (!Object.keys(patch).length) return;
  if (full) return { full: next, revision: next.revision };
  return { patch: { ...patch, capturedAt: next.capturedAt }, revision: next.revision };
}
