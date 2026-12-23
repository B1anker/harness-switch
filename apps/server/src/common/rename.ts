import { renameSync } from 'node:fs';

const TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [10, 25, 50, 100, 200];

/**
 * Replaces `to` with `from` atomically. POSIX rename(2) does this in one step; on Windows
 * MoveFileEx fails with EPERM or EBUSY while another handle (an indexer, antivirus, or a
 * concurrent reader) still has the destination open. Retrying briefly lets those
 * transient holders finish instead of failing the whole write.
 */
export function renameReplacing(from: string, to: string): void {
  if (process.platform !== 'win32') {
    renameSync(from, to);
    return;
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      const delay = RETRY_DELAYS_MS[attempt];
      if (!TRANSIENT_CODES.has(code) || delay === undefined) {
        throw error;
      }
      sleepSync(delay);
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
