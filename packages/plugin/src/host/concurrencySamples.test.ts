import { expect, test } from 'bun:test';
import type { MagpieStateSnapshot } from '@magpie-mobile/protocol';
import { ConcurrencySamples } from './collectTrace';

test('only sustained per-account occupancy above 20 becomes high concurrency', () => {
  const tracker = new ConcurrencySamples();
  const seat = (accountPin: string, busyRequests: number): MagpieStateSnapshot['seatHealth'][number] => ({
    restKey: accountPin, accountPin, providerId: 'codex', providerName: 'Codex', displayLabel: accountPin,
    busyRequests, state: 'busy', canUnrest: false,
  });
  const sample = (ms: number, a: number, b = 0) => tracker.observe([seat('a', a), seat('b', b)], ms).map(s => !!s.highConcurrency);
  expect(sample(0,11,11)).toEqual([false,false]);
  expect(sample(30_000,20)).toEqual([false,false]);
  expect(sample(60_000,21)).toEqual([false,false]);
  expect(sample(60_500,21)).toEqual([false,false]);
  expect(sample(90_000,21)).toEqual([true,false]);
  expect(sample(91_000,20)).toEqual([false,false]);
  expect(sample(92_000,22)).toEqual([false,false]);
  expect(sample(240_000,22)).toEqual([false,false]);
});
