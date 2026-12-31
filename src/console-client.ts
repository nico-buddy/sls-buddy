import fs from "node:fs";
import { loadLoginConfig, type LoginConfig } from "./auth/login-config";
import { login } from "./auth/login";
import {
  breakStaleLoginLock,
  loginLockHeld,
  tryAcquireLoginLock,
} from "./auth/lock";
import {
  clearLoginFailure,
  readLoginFailure,
  recordLoginFailure,
} from "./auth/login-failure";
import { sessionPath, type PathOptions } from "./auth/paths";
import {
  CONSOLE,
  cookieHeader,
  loadSession,
  openConsoleSession,
  saveSecToken,
  type ConsoleSession,
} from "./auth/session";
import { ConnectionError, ConfigError, LoginError, SlsError, describeError } from "./errors";
import type { GetLogsParams, ListLogStoresParams, SlsClient } from "./sls-client";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";
const PEER_POLL_MS = 200;

export interface EnsureSessionOptions extends PathOptions {
  stderr?: NodeJS.WritableStream;
  loginFn?: (config: LoginConfig, options?: PathOptions) => Promise<unknown>;
  loginConfig?: LoginConfig;
  /** Drop the cached SEC_TOKEN and re-read it from the console page. */
  refreshToken?: boolean;
  /** Test seam: overrides the polling sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** How long a failed login is remembered so peers fail fast. Default 60s. */
  failureCooldownMs?: number;
}

export interface LoginCommandOptions extends EnsureSessionOptions {
  loginConfig: LoginConfig;
}

export interface RequireSessionOptions extends PathOptions {
  forceRefreshToken?: boolean;
}

export async function requireConsoleSession(
  options: RequireSessionOptions = {}
): Promise<ConsoleSession> {
  const session = loadSession(options);
  if (!session) {
    throw new ConfigError("No console session. Run slsb login.");
  }
  const cookie = cookieHeader(session.cookies);
  if (!cookie) throw new ConfigError("No console session. Run slsb login.");
  if (!options.forceRefreshToken && session.secToken) {
    return { cookie, secToken: session.secToken };
  }
  try {
    const opened = await openConsoleSession(session.cookies);
    if (opened.secToken) saveSecToken(opened.secToken, options);
    return { cookie: opened.cookie || cookie, secToken: opened.secToken };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/过期|login/i.test(message)) {
      throw new ConfigError(message);
    }
    throw new ConnectionError(message);
  }
}

export async function ensureConsoleSession(
  options: EnsureSessionOptions = {}
): Promise<ConsoleSession> {
  const stderr = options.stderr ?? process.stderr;
  const waitMs = options.sleep ?? defaultSleep;
  const waitStart = Date.now();
  let announced = false;

  for (;;) {
    try {
      return await requireConsoleSession({
        ...options,
        forceRefreshToken: options.refreshToken,
      });
    } catch (err) {
      if (!needsLogin(err)) throw err;
    }

    // A recent failure means launching Chrome again would just repeat it; the
    // remaining waiters should fail fast with the original reason instead.
    const knownFailure = readLoginFailure(options);
    if (knownFailure) throw staleLoginFailureError(knownFailure);

    const lock = tryAcquireLoginLock(options);
    if (lock) {
      try {
        // Another process may have refreshed the session right before we got
        // the lock; check once more before launching a browser.
        try {
          return await requireConsoleSession({
            ...options,
            forceRefreshToken: options.refreshToken,
          });
        } catch (err) {
          if (!needsLogin(err)) throw err;
        }
        // Someone may have failed and released the lock between our first
        // check and acquiring it.
        const failureAfterLock = readLoginFailure(options);
        if (failureAfterLock) throw staleLoginFailureError(failureAfterLock);
        if (!announced) {
          stderr.write("slsb: no valid console session, logging in...\n");
          announced = true;
        }
        const loginConfig =
          options.loginConfig ?? loadLoginConfig({ ...options, requirePassword: true });
        try {
          await (options.loginFn ?? login)(loginConfig, options);
        } catch (err) {
          recordLoginFailure(describeError(err), {
            ...options,
            cooldownMs: options.failureCooldownMs,
          });
          throw err;
        }
        clearLoginFailure(options);
        return await requireConsoleSession({
          ...options,
          forceRefreshToken: options.refreshToken,
        });
      } finally {
        lock.release();
      }
    }

    // Another process is logging in. Wait for its session instead of racing
    // it on the shared Chrome profile (which fails almost instantly).
    const budgetMs = loginWaitBudgetMs(options);
    const deadline = waitStart + budgetMs;
    if (Date.now() >= deadline) {
      throw new LoginError(
        `等待其他 slsb 进程完成登录超时（${Math.round(budgetMs / 1000)}s）`
      );
    }
    if (!announced) {
      stderr.write("slsb: another process is logging in, waiting for its session...\n");
      announced = true;
    }
    const outcome = await waitForPeerLogin(options, deadline, waitMs);
    if (outcome === "timeout") {
      throw new LoginError(
        `等待其他 slsb 进程完成登录超时（${Math.round(budgetMs / 1000)}s）`
      );
    }
  }
}

function staleLoginFailureError(failure: { reason: string; until: number }): LoginError {
  const remaining = Math.max(1, Math.ceil((failure.until - Date.now()) / 1000));
  return new LoginError(
    `上次登录失败：${failure.reason}（约 ${remaining}s 后自动重试；修复后可直接执行 slsb login）`
  );
}

/**
 * Explicit `slsb login`: waits for an in-flight peer login, reuses its session
 * if it succeeded, and otherwise logs in under the same lock. A failure
 * recorded before this command started is ignored (the user is deliberately
 * retrying); a failure recorded by a peer while we waited is surfaced.
 */
export async function loginExclusive(options: LoginCommandOptions): Promise<unknown> {
  const stderr = options.stderr ?? process.stderr;
  const waitMs = options.sleep ?? defaultSleep;
  const waitStart = Date.now();
  let announced = false;
  let waitedForPeer = false;

  for (;;) {
    const recent = readLoginFailure(options);
    if (recent && recent.failedAt >= waitStart) throw staleLoginFailureError(recent);

    // A peer may have written a fresh session while we were waiting (possibly
    // releasing the lock already); reuse it instead of logging in again.
    if (waitedForPeer && sessionModifiedSince(options, waitStart)) {
      const session = loadSession(options);
      if (session) {
        return {
          ok: true,
          accountType: "ram",
          username: options.loginConfig.username,
          cookieCount: session.cookies.length,
          sessionFile: sessionPath(options),
          url: "(reused session refreshed by another slsb process)",
        };
      }
    }

    const lock = tryAcquireLoginLock(options);
    if (lock) {
      try {
        const failureAfterLock = readLoginFailure(options);
        if (failureAfterLock && failureAfterLock.failedAt >= waitStart) {
          throw staleLoginFailureError(failureAfterLock);
        }
        let result: unknown;
        try {
          result = await (options.loginFn ?? login)(options.loginConfig, options);
        } catch (err) {
          recordLoginFailure(describeError(err), {
            ...options,
            cooldownMs: options.failureCooldownMs,
          });
          throw err;
        }
        clearLoginFailure(options);
        return result;
      } finally {
        lock.release();
      }
    }

    waitedForPeer = true;
    const budgetMs = loginWaitBudgetMs(options);
    const deadline = waitStart + budgetMs;
    if (Date.now() >= deadline) {
      throw new LoginError(
        `等待其他 slsb 进程完成登录超时（${Math.round(budgetMs / 1000)}s）`
      );
    }
    if (!announced) {
      stderr.write("slsb: another process is logging in, waiting for it...\n");
      announced = true;
    }
    const outcome = await waitForPeerLogin(options, deadline, waitMs);
    if (outcome === "timeout") {
      throw new LoginError(
        `等待其他 slsb 进程完成登录超时（${Math.round(budgetMs / 1000)}s）`
      );
    }
  }
}

function sessionModifiedSince(options: PathOptions, sinceMs: number): boolean {
  try {
    return fs.statSync(sessionPath(options)).mtimeMs >= sinceMs;
  } catch {
    return false;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loginWaitBudgetMs(options: EnsureSessionOptions): number {
  try {
    const config =
      options.loginConfig ?? loadLoginConfig({ ...options, requirePassword: false });
    const timeout = Number(config.loginTimeoutSec) || 180;
    return (timeout + 15) * 1000;
  } catch {
    return 195 * 1000;
  }
}

async function waitForPeerLogin(
  options: EnsureSessionOptions,
  deadline: number,
  waitMs: (ms: number) => Promise<void>
): Promise<"changed" | "timeout"> {
  const file = sessionPath(options);
  const startedAt = Date.now();
  while (Date.now() < deadline) {
    try {
      if (fs.statSync(file).mtimeMs >= startedAt) return "changed";
    } catch {
      // session file may not exist yet
    }
    breakStaleLoginLock(options);
    if (!loginLockHeld(options)) return "changed";
    await waitMs(PEER_POLL_MS);
  }
  return "timeout";
}

function needsLogin(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /No console session|过期|重新执行 login|重新 login|SEC_TOKEN/i.test(message);
}

export function createConsoleSlsClient(
  session: ConsoleSession,
  refresh?: () => Promise<ConsoleSession>
): SlsClient {
  let current = session;

  async function call<T>(fn: (s: ConsoleSession) => Promise<T>): Promise<T> {
    try {
      return await fn(current);
    } catch (err) {
      if (!refresh || !isSessionInvalid(err)) throw err;
      current = await refresh();
      return fn(current);
    }
  }

  return {
    async getLogs(params: GetLogsParams) {
      const rows = await call((s) => getLogs(s, params));
      return { body: rows };
    },
    async listLogStores(params: ListLogStoresParams) {
      const logstores = await call((s) => listLogStores(s, params.projectName));
      return { body: { logstores } };
    },
  };
}

/** True when the console rejected the cached session/CSRF token. */
export function isSessionInvalid(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    /会话已过期|会话过期|SEC_TOKEN|重新执行 login|重新 login|未登录|登录已失效/.test(message) ||
    /console HTTP (401|403)\b/.test(message) ||
    /console code (401|403)\b/.test(message) ||
    /console returned non-JSON/.test(message)
  );
}

export async function getLogs(
  session: ConsoleSession,
  opts: GetLogsParams
): Promise<unknown[]> {
  const line = opts.line;
  const offset = opts.offset ?? 0;
  if (offset === 0) {
    return fetchLogsPage(session, { ...opts, page: 1, size: line });
  }
  if (offset % line === 0) {
    return fetchLogsPage(session, { ...opts, page: offset / line + 1, size: line });
  }

  const collected: unknown[] = [];
  let page = 1;
  while (collected.length < offset + line) {
    const batch = await fetchLogsPage(session, { ...opts, page, size: line });
    collected.push(...batch);
    if (batch.length < line) break;
    page += 1;
  }
  return collected.slice(offset, offset + line);
}

export async function listLogStores(
  session: ConsoleSession,
  project: string
): Promise<string[]> {
  const names: string[] = [];
  let page = 1;
  const size = 500;
  while (true) {
    const parsed = await postForm(
      session,
      "/console/logstore/list.json",
      {
        ProjectName: project,
        Page: String(page),
        Size: String(size),
      },
      `${CONSOLE}/lognext/project/${project}/overview`
    );
    const data = parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : {};
    const stores = Array.isArray(data.logStores) ? data.logStores : [];
    for (const item of stores) {
      const row = item as { LogStoreName?: string; logstoreName?: string; name?: string };
      const name = row && (row.LogStoreName || row.logstoreName || row.name);
      if (typeof name === "string" && name) names.push(name);
    }
    const total = Number(data.total);
    if (stores.length === 0) break;
    if (Number.isFinite(total) && names.length >= total) break;
    if (stores.length < size) break;
    page += 1;
  }
  return [...new Set(names)].sort();
}

async function fetchLogsPage(
  session: ConsoleSession,
  opts: GetLogsParams & { page: number; size: number }
): Promise<unknown[]> {
  const query = opts.query || "*";
  const body: Record<string, string> = {
    ProjectName: opts.projectName,
    LogStoreName: opts.logStoreName,
    from: String(opts.from),
    to: String(opts.to),
    query,
    Page: String(opts.page),
    Size: String(opts.size),
    Reverse: opts.reverse === false ? "false" : "true",
    pSql: query.includes("|") ? "true" : "false",
    fullComplete: "false",
    schemaFree: "false",
    needHighlight: "false",
  };
  if (opts.topic) body.Topic = opts.topic;

  const parsed = await postForm(
    session,
    "/console/logs/getLogs.json",
    body,
    `${CONSOLE}/lognext/project/${opts.projectName}/logsearch/${opts.logStoreName}`
  );
  if (parsed.success === false) {
    throw new SlsError(
      String(parsed.message || parsed.errorMessage || parsed.msg || "query failed")
    );
  }
  return Array.isArray(parsed.data) ? parsed.data : [];
}

async function postForm(
  session: ConsoleSession,
  pathname: string,
  fields: Record<string, string>,
  referer: string
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams(fields);
  let res: Response;
  try {
    res = await fetch(`${CONSOLE}${pathname}`, {
      method: "POST",
      headers: {
        Cookie: session.cookie,
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "X-CSRF-TOKEN": session.secToken,
        Origin: CONSOLE,
        Referer: referer,
        "User-Agent": UA,
      },
      body,
    });
  } catch (err) {
    throw new ConnectionError(err instanceof Error ? err.message : String(err));
  }

  const text = await res.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    if (res.status >= 300 && res.status < 400) {
      throw new ConfigError("控制台会话已过期，请重新执行 slsb login");
    }
    throw new SlsError(`console returned non-JSON HTTP ${res.status}: ${text.slice(0, 180)}`);
  }

  if (!res.ok) {
    const reason = parsed.message || parsed.errorMessage || parsed.msg || text.slice(0, 180);
    throw new SlsError(`console HTTP ${res.status}: ${reason}`);
  }
  if (parsed.code && String(parsed.code) !== "200") {
    throw new SlsError(
      String(parsed.message || parsed.errorMessage || parsed.msg || `console code ${parsed.code}`)
    );
  }
  return parsed;
}
