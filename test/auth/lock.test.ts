import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  breakStaleLoginLock,
  loginLockHeld,
  loginLockPath,
  tryAcquireLoginLock,
} from "../../src/auth/lock";

function makeOptions() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-lock-"));
  const appdata = path.join(root, "AppData", "Roaming");
  return {
    root,
    options: {
      env: { APPDATA: appdata } as NodeJS.ProcessEnv,
      homeDir: root,
      platform: "win32" as const,
    },
  };
}

describe("login lock", () => {
  it("only lets one holder in at a time", () => {
    const { root, options } = makeOptions();
    const first = tryAcquireLoginLock(options);
    expect(first).not.toBeNull();
    expect(loginLockHeld(options)).toBe(true);

    const second = tryAcquireLoginLock(options);
    expect(second).toBeNull();

    first!.release();
    expect(loginLockHeld(options)).toBe(false);
    const third = tryAcquireLoginLock(options);
    expect(third).not.toBeNull();
    third!.release();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("takes over a lock left behind by a dead pid", () => {
    const { root, options } = makeOptions();
    fs.mkdirSync(path.dirname(loginLockPath(options)), { recursive: true });
    fs.writeFileSync(loginLockPath(options), JSON.stringify({ pid: 999999, startedAt: 0 }));
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(loginLockPath(options), past, past);

    const lock = tryAcquireLoginLock(options);
    expect(lock).not.toBeNull();
    lock!.release();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("keeps a fresh lock held by a live process", () => {
    const { root, options } = makeOptions();
    fs.mkdirSync(path.dirname(loginLockPath(options)), { recursive: true });
    fs.writeFileSync(
      loginLockPath(options),
      JSON.stringify({ pid: process.pid, startedAt: Date.now() })
    );

    expect(tryAcquireLoginLock(options)).toBeNull();
    expect(breakStaleLoginLock(options)).toBe(false);
    expect(loginLockHeld(options)).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
