import { dlopen } from 'bun:ffi';
import { closeSync, constants, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

export function lockBridge(folder: string): (() => void) | undefined {
  const path = process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
  const lib = dlopen(path, { flock: { args: ['i32', 'i32'], returns: 'i32' } });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let fd: number;
  try { fd = openSync(join(folder, 'mobile-bridge.lock'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600); }
  catch (error) { lib.close(); throw error; }
  if (lib.symbols.flock(fd, 2 | 4) !== 0) { closeSync(fd); lib.close(); return; } // LOCK_EX | LOCK_NB
  return () => { closeSync(fd); lib.close(); };
}
