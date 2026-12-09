import { dlopen } from 'bun:ffi';
import { closeSync, constants, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

function lockWindowsFile(path: string): (() => void) | undefined {
  const lib = dlopen('kernel32.dll', {
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    GetLastError: { args: [], returns: 'u32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
  });
  // OPEN_ALWAYS with no sharing keeps the lock until the handle closes, including on process exit.
  const name = Buffer.from(`${path}\0`, 'utf16le');
  const handle = lib.symbols.CreateFileW(name, 0xc0000000, 0, null, 4, 0x00200000, 0n);
  if (handle === 0xffffffffffffffffn) {
    const error = lib.symbols.GetLastError();
    lib.close();
    if (error === 32) return; // ERROR_SHARING_VIOLATION
    throw new Error(`Could not open bridge lock (Win32 error ${error})`);
  }
  return () => { lib.symbols.CloseHandle(handle); lib.close(); };
}

export function lockBridge(folder: string, name = 'mobile-bridge.lock'): (() => void) | undefined {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, name);
  if (process.platform === 'win32') return lockWindowsFile(file);
  const path = process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
  const lib = dlopen(path, { flock: { args: ['i32', 'i32'], returns: 'i32' } });
  let fd: number;
  try { fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600); }
  catch (error) { lib.close(); throw error; }
  if (lib.symbols.flock(fd, 2 | 4) !== 0) { closeSync(fd); lib.close(); return; } // LOCK_EX | LOCK_NB
  return () => { closeSync(fd); lib.close(); };
}
