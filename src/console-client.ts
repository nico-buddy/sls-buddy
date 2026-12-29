import { loadLoginConfig, type LoginConfig } from "./auth/login-config";
import { login } from "./auth/login";
import type { PathOptions } from "./auth/paths";
import {
  CONSOLE,
  loadSession,
  openConsoleSession,
  type ConsoleSession,
} from "./auth/session";
import { ConnectionError, ConfigError, SlsError } from "./errors";
import type { GetLogsParams, ListLogStoresParams, SlsClient } from "./sls-client";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

export interface EnsureSessionOptions extends PathOptions {
  stderr?: NodeJS.WritableStream;
  loginFn?: (config: LoginConfig, options?: PathOptions) => Promise<unknown>;
  loginConfig?: LoginConfig;
}

export async function requireConsoleSession(
  options: PathOptions = {}
): Promise<ConsoleSession> {
  const session = loadSession(options);
  if (!session) {
    throw new ConfigError("No console session. Run slsb login.");
  }
  try {
    return await openConsoleSession(session.cookies);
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
  try {
    return await requireConsoleSession(options);
  } catch (err) {
    if (!needsLogin(err)) throw err;
    const stderr = options.stderr ?? process.stderr;
    stderr.write("slsb: no valid console session, logging in...\n");
    const loginConfig = options.loginConfig ?? loadLoginConfig({ ...options, requirePassword: true });
    await (options.loginFn ?? login)(loginConfig, options);
    return requireConsoleSession(options);
  }
}

function needsLogin(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /No console session|过期|重新执行 login|重新 login|SEC_TOKEN/i.test(message);
}

export function createConsoleSlsClient(session: ConsoleSession): SlsClient {
  return {
    async getLogs(params: GetLogsParams) {
      const rows = await getLogs(session, params);
      return { body: rows };
    },
    async listLogStores(params: ListLogStoresParams) {
      const logstores = await listLogStores(session, params.projectName);
      return { body: { logstores } };
    },
  };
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
