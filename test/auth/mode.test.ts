import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAuthMode } from "../../src/auth/mode";

describe("resolveAuthMode", () => {
  it("defaults to ak when config has no auth", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-auth-"));
    expect(resolveAuthMode(undefined, { env: {}, cwd: homeDir, homeDir })).toBe("ak");
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("reads auth from config even when a login config exists", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-auth-"));
    const dir = path.join(homeDir, "AppData", "Roaming", "slsb");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "login.json"), "{}");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ auth: "web" }));
    expect(
      resolveAuthMode(undefined, {
        env: { APPDATA: path.join(homeDir, "AppData", "Roaming") },
        cwd: homeDir,
        homeDir,
        platform: "win32",
      })
    ).toBe("web");
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("does not switch to console just because login config exists", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-auth-"));
    const dir = path.join(homeDir, "AppData", "Roaming", "slsb");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "login.json"), "{}");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ profiles: {} }));
    expect(
      resolveAuthMode(undefined, {
        env: { APPDATA: path.join(homeDir, "AppData", "Roaming") },
        cwd: homeDir,
        homeDir,
        platform: "win32",
      })
    ).toBe("ak");
    fs.rmSync(homeDir, { recursive: true, force: true });
  });

  it("honors --auth over config.auth", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-auth-"));
    fs.writeFileSync(path.join(homeDir, "slsb.config.json"), JSON.stringify({ auth: "web" }));
    expect(resolveAuthMode("ak", { env: {}, cwd: homeDir, homeDir })).toBe("ak");
    fs.rmSync(homeDir, { recursive: true, force: true });
  });
});
