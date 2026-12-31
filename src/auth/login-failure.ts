import fs from "node:fs";
import path from "node:path";
import { ensureSlsbUserDir, type PathOptions } from "./paths";

/**
 * Short-lived negative cache for failed logins.
 *
 * Without it, N processes that all hit an expired session take turns launching
 * Chrome and failing one after another (N x login latency). The first failure
 * is recorded here so the rest fail fast with the same reason instead of
 * staging a retry storm, and so the next scheduled run backs off briefly.
 */

export interface LoginFailure {
  failedAt: number;
  until: number;
  reason: string;
}

export const DEFAULT_FAILURE_COOLDOWN_MS = 60_000;

export interface RecordFailureOptions extends PathOptions {
  cooldownMs?: number;
}

export function loginFailurePath(options: PathOptions = {}): string {
  return path.join(ensureSlsbUserDir(options), "login-failure.json");
}

export function recordLoginFailure(
  reason: string,
  options: RecordFailureOptions = {},
  now: number = Date.now()
): void {
  const cooldownMs = options.cooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS;
  const payload: LoginFailure = {
    failedAt: now,
    until: now + cooldownMs,
    reason: reason.slice(0, 300),
  };
  try {
    const file = loginFailurePath(options);
    fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  } catch {
    // diagnostics/coordination must never break the error path
  }
}

export function readLoginFailure(
  options: PathOptions = {},
  now: number = Date.now()
): LoginFailure | null {
  let file: string;
  try {
    file = loginFailurePath(options);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LoginFailure>;
    if (
      !parsed ||
      typeof parsed.until !== "number" ||
      typeof parsed.failedAt !== "number" ||
      typeof parsed.reason !== "string" ||
      !Number.isFinite(parsed.until)
    ) {
      return null;
    }
    if (parsed.until <= now) {
      try {
        fs.unlinkSync(file);
      } catch {
        // already gone
      }
      return null;
    }
    return parsed as LoginFailure;
  } catch {
    return null;
  }
}

export function clearLoginFailure(options: PathOptions = {}): void {
  try {
    fs.unlinkSync(loginFailurePath(options));
  } catch {
    // already gone
  }
}
