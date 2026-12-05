import { closeSync, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { randomId } from '@magpie-mobile/protocol';

export function atomicWrite(path: string, data: string, mode = 0o600): void {
  // Refuse surprising symlink targets and never truncate the current file.
  try {
    if (!lstatSync(path).isFile()) throw new Error('Expected a regular file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const folder = dirname(path);
  const temporary = join(folder, `.${basename(path)}.${randomId()}.tmp`);
  const fd = openSync(temporary, 'wx', mode);
  let renamed = false;
  try {
    try {
      writeFileSync(fd, data, 'utf8');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temporary, path);
    renamed = true;
    // Windows cannot fsync a directory through a Node file descriptor.
    if (process.platform !== 'win32') {
      const dir = openSync(folder, 'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    }
  } finally {
    if (!renamed) unlinkSync(temporary);
  }
}

export class Serial {
  private tail: Promise<void> = Promise.resolve();
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.then(() => undefined, () => undefined);
    return next;
  }
}
