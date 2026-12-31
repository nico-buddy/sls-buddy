import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createConsoleSlsClient,
  ensureConsoleSession,
  getLogs,
  loginExclusive,
  requireConsoleSession,
} from "../src/console-client";
import { LoginError } from "../src/errors";
import {
  clearLoginFailure,
  readLoginFailure,
  recordLoginFailure,
} from "../src/auth/login-failure";

function makeOptions() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-console-"));
  const appdata = path.join(root, "AppData", "Roaming");
  const dir = path.join(appdata, "slsb");
  fs.mkdirSync(dir, { recursive: true });
  return {
    root,
    dir,
    sessionFile: path.join(dir, "session.json"),
    options: {
      env: { APPDATA: appdata } as NodeJS.ProcessEnv,
      homeDir: root,
      platform: "win32" as const,
    },
  };
}

const COOKIE = {
  name: "login_aliyunid_ticket",
  value: "ticket",
  domain: ".aliyun.com",
  expires: Math.floor(Date.now() / 1000) + 3600,
};

function writeSession(file: string, extra: Record<string, unknown> = {}): void {
  fs.writeFileSync(
    file,
    JSON.stringify({ savedAt: new Date().toISOString(), cookies: [COOKIE], ...extra }),
    "utf8"
  );
}

describe("console getLogs pagination", () => {
  it("maps offset 0 to page 1", async () => {
    const pages: number[] = [];
    const original = global.fetch;
    global.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      const page = Number(new URLSearchParams(body).get("Page"));
      pages.push(page);
      return new Response(JSON.stringify({ data: [{ __time__: 1 }] }), { status: 200 });
    }) as typeof fetch;

    try {
      await getLogs(
        { cookie: "a=b", secToken: "tok" },
        {
          projectName: "p",
          logStoreName: "ls",
          from: 1,
          to: 2,
          query: "*",
          line: 20,
          offset: 0,
          reverse: true,
        }
      );
      expect(pages).toEqual([1]);
    } finally {
      global.fetch = original;
    }
  });
});

describe("console session cache", () => {
  it("reuses the cached SEC_TOKEN without touching the network", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile, { secToken: "cached-token" });
    const original = global.fetch;
    global.fetch = (async () => {
      throw new Error("network should not be called");
    }) as typeof fetch;
    try {
      const session = await requireConsoleSession(options);
      expect(session.secToken).toBe("cached-token");
      expect(session.cookie).toContain("login_aliyunid_ticket=ticket");
    } finally {
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("scrapes SEC_TOKEN once and persists it next to the cookies", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    const original = global.fetch;
    let calls = 0;
    global.fetch = (async () => {
      calls += 1;
      return new Response(`<html><script>window.SEC_TOKEN = "fresh-token"</script></html>`, {
        status: 200,
      });
    }) as typeof fetch;
    try {
      const session = await requireConsoleSession(options);
      expect(session.secToken).toBe("fresh-token");
      expect(calls).toBe(1);
      const stored = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
      expect(stored.secToken).toBe("fresh-token");
      expect(stored.cookies.length).toBe(1);

      // Second call must hit the cache.
      const again = await requireConsoleSession(options);
      expect(again.secToken).toBe("fresh-token");
      expect(calls).toBe(1);
    } finally {
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("forceRefreshToken re-reads the token even when one is cached", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile, { secToken: "old-token" });
    const original = global.fetch;
    global.fetch = (async () =>
      new Response(`<html>SEC_TOKEN: 'new-token'</html>`, { status: 200 })) as typeof fetch;
    try {
      const session = await requireConsoleSession({ ...options, forceRefreshToken: true });
      expect(session.secToken).toBe("new-token");
      const stored = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
      expect(stored.secToken).toBe("new-token");
    } finally {
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("ensureConsoleSession single-flight login", () => {
  it("logs in once when it owns the lock", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    const original = global.fetch;
    let loggedIn = false;
    global.fetch = (async () => {
      if (!loggedIn) {
        return new Response("", {
          status: 302,
          headers: { location: "https://account.aliyun.com/login/login.htm" },
        });
      }
      return new Response(`<html>SEC_TOKEN: 'fresh'</html>`, { status: 200 });
    }) as typeof fetch;
    let loginCalls = 0;
    const stderr = { write: () => true } as unknown as NodeJS.WritableStream;
    try {
      const session = await ensureConsoleSession({
        ...options,
        stderr,
        sleep: async () => undefined,
        loginConfig: {
          accountType: "ram",
          username: "u@d.onaliyun.com",
          password: "p",
          mfaSecret: "",
          headed: false,
          loginTimeoutSec: 180,
          chromePath: "",
          configFile: "",
        },
        loginFn: async () => {
          loginCalls += 1;
          loggedIn = true;
          writeSession(sessionFile);
          return { ok: true };
        },
      });
      expect(loginCalls).toBe(1);
      expect(session.secToken).toBe("fresh");
    } finally {
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("waits for a peer process instead of launching a second login", async () => {
    const { root, dir, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    // A fresh lock file held by another (live) process.
    const lockFile = path.join(dir, "login.lock");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    const original = global.fetch;
    global.fetch = (async () =>
      new Response("", {
        status: 302,
        headers: { location: "https://account.aliyun.com/login/login.htm" },
      })) as typeof fetch;
    let loginCalls = 0;
    const stderrChunks: string[] = [];
    const stderr = {
      write: (chunk: string) => {
        stderrChunks.push(chunk);
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    const timer = setTimeout(() => {
      writeSession(sessionFile, { secToken: "peer-token" });
      fs.unlinkSync(lockFile);
    }, 40);

    try {
      const session = await ensureConsoleSession({
        ...options,
        stderr,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
        loginFn: async () => {
          loginCalls += 1;
          return { ok: true };
        },
      });
      expect(loginCalls).toBe(0);
      expect(session.secToken).toBe("peer-token");
      expect(stderrChunks.join("")).toContain("waiting for its session");
    } finally {
      clearTimeout(timer);
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

const LOGIN_CONFIG = {
  accountType: "ram" as const,
  username: "u@d.onaliyun.com",
  password: "p",
  mfaSecret: "",
  headed: false,
  loginTimeoutSec: 2,
  chromePath: "",
  configFile: "",
};

function silentStderr(): NodeJS.WritableStream {
  return { write: () => true } as unknown as NodeJS.WritableStream;
}

function redirectToLogin(): typeof fetch {
  return (async () =>
    new Response("", {
      status: 302,
      headers: { location: "https://account.aliyun.com/login/login.htm" },
    })) as typeof fetch;
}

describe("login failure cooldown", () => {
  it("remembers a failed login so the next process fails fast instead of launching Chrome again", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    const original = global.fetch;
    global.fetch = redirectToLogin();
    let calls = 0;
    const loginFn = async () => {
      calls += 1;
      throw new LoginError("RAM 登录失败：用户名或密码错误");
    };
    try {
      await expect(
        ensureConsoleSession({
          ...options,
          stderr: silentStderr(),
          sleep: async () => undefined,
          loginConfig: LOGIN_CONFIG,
          loginFn,
        })
      ).rejects.toThrow("用户名或密码错误");
      expect(calls).toBe(1);

      await expect(
        ensureConsoleSession({
          ...options,
          stderr: silentStderr(),
          sleep: async () => undefined,
          loginConfig: LOGIN_CONFIG,
          loginFn,
        })
      ).rejects.toThrow(/上次登录失败.*用户名或密码错误/);
      expect(calls).toBe(1);
    } finally {
      global.fetch = original;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explicit login ignores an old failure record and clears it on success", async () => {
    const { root, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    recordLoginFailure("旧错误", options, Date.now() - 2000);
    let calls = 0;
    try {
      const result = (await loginExclusive({
        ...options,
        stderr: silentStderr(),
        loginConfig: LOGIN_CONFIG,
        loginFn: async () => {
          calls += 1;
          writeSession(sessionFile);
          return { ok: true };
        },
      })) as { ok: boolean };
      expect(calls).toBe(1);
      expect(result.ok).toBe(true);
      expect(readLoginFailure(options)).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explicit login waits for a peer and reuses its fresh session", async () => {
    const { root, dir, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    const lockFile = path.join(dir, "login.lock");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    const timer = setTimeout(() => {
      writeSession(sessionFile, { secToken: "peer-token" });
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // already released
      }
    }, 40);
    let calls = 0;
    const stderrChunks: string[] = [];
    try {
      const result = (await loginExclusive({
        ...options,
        stderr: {
          write: (chunk: string) => {
            stderrChunks.push(chunk);
            return true;
          },
        } as unknown as NodeJS.WritableStream,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
        loginConfig: LOGIN_CONFIG,
        loginFn: async () => {
          calls += 1;
          return { ok: true };
        },
      })) as { ok: boolean; cookieCount: number; url: string };
      expect(calls).toBe(0);
      expect(result.ok).toBe(true);
      expect(result.cookieCount).toBe(1);
      expect(result.url).toContain("reused");
      expect(stderrChunks.join("")).toContain("waiting for it");
    } finally {
      clearTimeout(timer);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("explicit login surfaces a peer failure recorded while waiting", async () => {
    const { root, dir, sessionFile, options } = makeOptions();
    writeSession(sessionFile);
    const lockFile = path.join(dir, "login.lock");
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    const timer = setTimeout(() => {
      recordLoginFailure("RAM 登录失败：需要 MFA", options);
      try {
        fs.unlinkSync(lockFile);
      } catch {
        // already released
      }
    }, 40);
    let calls = 0;
    try {
      await expect(
        loginExclusive({
          ...options,
          stderr: silentStderr(),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
          loginConfig: LOGIN_CONFIG,
          loginFn: async () => {
            calls += 1;
            return { ok: true };
          },
        })
      ).rejects.toThrow(/上次登录失败.*需要 MFA/);
      expect(calls).toBe(0);
    } finally {
      clearTimeout(timer);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("clears the failure record when a login succeeds", () => {
    const { root, options } = makeOptions();
    recordLoginFailure("boom", options);
    expect(readLoginFailure(options)?.reason).toBe("boom");
    clearLoginFailure(options);
    expect(readLoginFailure(options)).toBeNull();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("createConsoleSlsClient token refresh", () => {
  it("refreshes the token and retries once when the console rejects it", async () => {
    const original = global.fetch;
    const tokens: string[] = [];
    global.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      tokens.push(headers["X-CSRF-TOKEN"]);
      if (tokens.length === 1) {
        return new Response("<html>please login</html>", { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ __time__: 1 }] }), { status: 200 });
    }) as typeof fetch;
    let refreshes = 0;
    try {
      const client = createConsoleSlsClient({ cookie: "a=b", secToken: "stale" }, async () => {
        refreshes += 1;
        return { cookie: "a=b", secToken: "fresh" };
      });
      const result = (await client.getLogs({
        projectName: "p",
        logStoreName: "ls",
        from: 1,
        to: 2,
        query: "*",
        line: 20,
        offset: 0,
        reverse: true,
      })) as { body: unknown[] };
      expect(refreshes).toBe(1);
      expect(tokens).toEqual(["stale", "fresh"]);
      expect(result.body.length).toBe(1);
    } finally {
      global.fetch = original;
    }
  });
});
