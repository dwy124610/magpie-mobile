import { expect, test } from 'bun:test';
import { snapshotSchema, stateSyncSchema } from '@magpie-mobile/protocol';
import { probeSnapshot } from '../../../scripts/relay-probe';
import { snapshotUpdate } from './stateUpdate';

const mac = { macId: 'fixture-mac-0000000000', hostname: 'QA', magpieVersion: 'fixture', gatewayPort: 3425 };

test('ordinary sync sends a lossless v1 patch without unrelated catalogs', () => {
  const previous = probeSnapshot(mac, 1);
  previous.providerPresets = Array.from({ length: 100 }, (_, i) => ({ id: `provider-${i}`, name: `Provider ${i}`, authKind: 'api_key' }));
  const next = structuredClone(previous);
  next.revision++;
  next.profiles = [{ name: 'Work', active: true }];
  const update = stateSyncSchema.parse(snapshotUpdate(previous, next));
  expect('patch' in update).toBe(true);
  if (!('patch' in update)) throw new Error('Expected patch');
  expect(Object.keys(update.patch).sort()).toEqual(['capturedAt', 'profiles']);
  expect(snapshotSchema.parse({ ...previous, ...update.patch, revision: update.revision })).toEqual(next);
  expect(JSON.stringify(update).length).toBeLessThan(JSON.stringify(next).length / 10);
});

test('timestamp-only polls do not publish; initial state, identity changes and deletions use full snapshots', () => {
  const previous = probeSnapshot(mac, 1);
  const next = { ...structuredClone(previous), revision: 2, capturedAt: new Date().toISOString() };
  expect(snapshotUpdate(previous, next)).toBeUndefined();
  expect(snapshotUpdate(undefined, next)).toHaveProperty('full', next);
  expect(snapshotUpdate({ ...previous, allowedProvider: 'fixture' }, next)).toHaveProperty('full', next);
  const renamed = { ...next, macInfo: { ...next.macInfo, hostname: 'Renamed' } };
  expect(snapshotUpdate(previous, renamed)).toHaveProperty('full', renamed);
});
