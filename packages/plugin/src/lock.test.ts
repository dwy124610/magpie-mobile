import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockBridge } from './lock';

test('the bridge lock excludes a second opener and can be acquired again after release', () => {
  const folder = mkdtempSync(join(tmpdir(), 'magpie-mobile-锁-'));
  try {
    const release = lockBridge(folder);
    expect(release).toBeFunction();
    try {
      const second = lockBridge(folder);
      second?.();
      expect(second).toBeUndefined();
    } finally { release?.(); }
    const reacquired = lockBridge(folder);
    reacquired?.();
    expect(reacquired).toBeFunction();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
