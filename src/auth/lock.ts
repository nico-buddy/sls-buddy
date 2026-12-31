import fs from "node:fs";
import path from "node:path";
import { ensureSlsbUserDir, type PathOptions } from "./paths";

/**
 * Cross-process single-flight lock for RAM web login.
 *
 * Every slsb invocation shares the same persistent Chrome profile. If two
 * processes launch Chrome at once (scheduled tasks + interactive commands),
 * the second one fails immediately with an opaque Playwright error, and the
 * whole machine ends up in a retry storm. The lock makes one process log in
 * while the others wait for its session.
 */

export interface LoginLock {
  release(): void;
}

interface LockInfo {
  pid?: number;
  startedAt?: number;
}

export interface AcquireLockOptions extends PathOptions {
  /** A lock older than this is treated as abandoned even if the pid looks alive. */
  staleAfterMs?: number;
}

const DEFAULT_STALE_AFTER_MS = 5 * 60 * 1000;

export function loginLockPath(options: PathOptions = {}): string {
  return path.join(ensureSlsbUserDir(options), "login.lock");
}

export function tryAcquireLoginLock(options: AcquireLockOptions = {}): LoginLock | null {
  const file = loginLockPath(options);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx");
      try {
        const info: LockInfo = { pid: process.pid, startedAt: Date.now() };
        fs.writeSync(fd, JSON.stringify(info));
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      return {
        release() {
          if (released) return;
          released = true;
          try {
            const info = readLockInfo(file);
            if (info?.pid === process.pid) fs.unlinkSync(file);
          } catch {
            // lock already gone
          }
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      if (!breakStaleLock(file, options)) return null;
    }
  }
  return null;
}

/** Remove the lock when its owner is gone or it is too old. Returns true if removed. */
export function breakStaleLoginLock(options: AcquireLockOptions = {}): boolean {
  return breakStaleLock(loginLockPath(options), options);
}

export function loginLockHeld(options: PathOptions = {}): boolean {
  return fs.existsSync(loginLockPath(options));
}

function breakStaleLock(file: string, options: AcquireLockOptions): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return true; // vanished, caller can retry
  }
  const info = readLockInfo(file);
  const age = Date.now() - stat.mtimeMs;
  const staleAfter = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const ownerDead = typeof info?.pid === "number" && !isProcessAlive(info.pid);
  if (age > staleAfter || (ownerDead && age > 2000)) {
    try {
      fs.unlinkSync(file);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function readLockInfo(file: string): LockInfo | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as LockInfo;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}
