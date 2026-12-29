import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { ConfigError } from "../errors";
import { extractMfaSecret } from "./totp";
import {
  defaultLoginConfigPath,
  loginConfigPath,
  type PathOptions,
} from "./paths";

export interface LoginConfig {
  accountType: "ram";
  username: string;
  password: string;
  mfaSecret: string;
  headed: boolean;
  loginTimeoutSec: number;
  chromePath: string;
  configFile: string;
}

export interface LoadLoginConfigOptions extends PathOptions {
  requirePassword?: boolean;
}

export function loadLoginConfig(options: LoadLoginConfigOptions = {}): LoginConfig {
  const env = options.env ?? process.env;
  const file = loginConfigPath(options);
  if (!file || !fs.existsSync(file)) {
    throw new ConfigError(
      `缺少登录配置。请把 slsb.login.example.json 复制为 ${defaultLoginConfigPath(options)} 并填写，或设置 SLSB_LOGIN_CONFIG。`
    );
  }

  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  const username = String(raw.username || "").trim();
  const password = envOrValue(
    raw.password,
    String(raw.passwordEnv || "SLSB_PASSWORD"),
    env,
    ["SLSB_PASSWORD", "SLSW_PASSWORD"]
  );
  const mfaSecret = extractMfaSecret(
    envOrValue(
      raw.mfaSecret,
      String(raw.mfaSecretEnv || "SLSB_MFA_SECRET"),
      env,
      ["SLSB_MFA_SECRET", "SLSW_MFA_SECRET"]
    )
  );

  if (!username) throw new ConfigError("配置缺少 username");
  if (!/^[^@\s]+@[^@\s]+$/.test(username)) {
    throw new ConfigError("RAM 登录名必须是完整格式，例如 user@domain.onaliyun.com");
  }
  if (options.requirePassword !== false && !password) {
    throw new ConfigError("配置缺少 password，或未设置环境变量 SLSB_PASSWORD / SLSW_PASSWORD");
  }

  return {
    accountType: "ram",
    username,
    password,
    mfaSecret,
    headed: raw.headed === true,
    loginTimeoutSec: Number(raw.loginTimeoutSec || 180),
    chromePath:
      String(raw.chromePath || "") ||
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    configFile: file,
  };
}

function envOrValue(
  value: unknown,
  envName: string,
  env: NodeJS.ProcessEnv,
  fallbacks: string[]
): string {
  const names = [envName, ...fallbacks.filter((name) => name !== envName)];
  for (const name of names) {
    const fromEnv = readEnv(name, env);
    if (fromEnv) return fromEnv;
  }
  return typeof value === "string" ? value : "";
}

function readEnv(name: string, env: NodeJS.ProcessEnv): string {
  if (env[name]) return env[name]!;
  if (env !== process.env) return "";
  const fromWindows = readWindowsEnv(name);
  if (fromWindows) {
    process.env[name] = fromWindows;
    return fromWindows;
  }
  return "";
}

function readWindowsEnv(name: string): string {
  if (process.platform !== "win32") return "";
  for (const hive of [
    "HKCU\\Environment",
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  ]) {
    try {
      const out = execFileSync("reg", ["query", hive, "/v", name], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const match = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)$`, "im"));
      if (match && match[1].trim()) return match[1].trim();
    } catch {
      // missing in this hive
    }
  }
  return "";
}
