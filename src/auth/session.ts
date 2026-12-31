import fs from "node:fs";
import {
  ensureSlsbUserDir,
  fallbackSessionPath,
  sessionPath,
  type PathOptions,
} from "./paths";

export const CONSOLE = "https://sls.console.aliyun.com";

export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  expires?: number;
}

export interface StoredSession {
  savedAt?: string;
  cookies: Cookie[];
  /** Cached console CSRF token; avoids re-fetching the console HTML on every command. */
  secToken?: string;
  secTokenAt?: string;
}

export interface ConsoleSession {
  cookie: string;
  secToken: string;
}

export function saveSession(cookies: Cookie[], options: PathOptions = {}): string {
  ensureSlsbUserDir(options);
  const file = sessionPath(options);
  fs.writeFileSync(
    file,
    JSON.stringify({ savedAt: new Date().toISOString(), cookies }, null, 2),
    "utf8"
  );
  return file;
}

/** Persist the SEC_TOKEN scraped from the console page next to the cookies. */
export function saveSecToken(secToken: string, options: PathOptions = {}): void {
  if (!secToken) return;
  const file = sessionPath(options);
  let payload: StoredSession;
  try {
    payload = JSON.parse(fs.readFileSync(file, "utf8")) as StoredSession;
  } catch {
    return;
  }
  if (!payload || !Array.isArray(payload.cookies) || payload.cookies.length === 0) return;
  const next: StoredSession = {
    ...payload,
    secToken,
    secTokenAt: new Date().toISOString(),
  };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // best effort
    }
  }
}

export function loadSession(options: PathOptions = {}): StoredSession | null {
  for (const file of [sessionPath(options), fallbackSessionPath(options)]) {
    if (!fs.existsSync(file)) continue;
    const payload = JSON.parse(fs.readFileSync(file, "utf8")) as StoredSession;
    if (Array.isArray(payload.cookies) && payload.cookies.length > 0) return payload;
  }
  return null;
}

export function cookieHeader(cookies: Cookie[]): string {
  const now = Date.now() / 1000;
  return cookies
    .filter((c) => !c.expires || c.expires < 0 || c.expires > now)
    .filter((c) => {
      const domain = String(c.domain || "").replace(/^\./, "");
      return domain === "aliyun.com" || domain.endsWith(".aliyun.com");
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

export function extractSecToken(html: string): string {
  const patterns = [
    /SEC_TOKEN["']?\s*[:=]\s*["']([^"']+)["']/,
    /secToken["']?\s*[:=]\s*["']([^"']+)["']/,
    /sec_token["']?\s*[:=]\s*["']([^"']+)["']/,
  ];
  for (const re of patterns) {
    const m = String(html || "").match(re);
    if (m) return m[1];
  }
  return "";
}

export async function openConsoleSession(cookies: Cookie[]): Promise<ConsoleSession> {
  const cookie = cookieHeader(cookies);
  if (!cookie) throw new Error("会话里没有可用的阿里云 Cookie");
  const res = await fetch(`${CONSOLE}/`, {
    headers: {
      Cookie: cookie,
      Accept: "text/html,application/xhtml+xml",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
      Referer: `${CONSOLE}/`,
    },
    redirect: "manual",
  });
  const location = res.headers.get("location") || "";
  if (res.status >= 300 && res.status < 400 && /login|signin|account\.aliyun/i.test(location)) {
    throw new Error("控制台会话已过期，请重新执行 login");
  }
  const html = await res.text();
  if (/阿里云登录|RAM User Logon|account\.aliyun\.com\/login/i.test(html) && !/SEC_TOKEN/.test(html)) {
    throw new Error("控制台会话已过期，请重新执行 login");
  }
  const secToken = extractSecToken(html);
  if (!secToken) throw new Error("已拿到 Cookie，但页面里没有 SEC_TOKEN，请重新 login");
  return { cookie, secToken };
}
