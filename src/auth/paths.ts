import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface PathOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export function slsbUserDir(options: PathOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return path.join(env.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "slsb");
  }
  return path.join(env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"), "slsb");
}

export function slswUserDir(options: PathOptions = {}): string {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  if (platform === "win32") {
    return path.join(env.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "slsw");
  }
  return path.join(env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"), "slsw");
}

export function loginConfigPath(options: PathOptions = {}): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  for (const key of ["SLSB_LOGIN_CONFIG", "SLSW_CONFIG"]) {
    if (env[key]) return path.resolve(cwd, env[key]!);
  }

  for (const name of ["slsb.login.json", "slsw.config.json"]) {
    const local = path.join(cwd, name);
    if (fs.existsSync(local)) return local;
  }

  const slsbLogin = path.join(slsbUserDir(options), "login.json");
  if (fs.existsSync(slsbLogin)) return slsbLogin;

  const slswConfig = path.join(slswUserDir(options), "config.json");
  if (fs.existsSync(slswConfig)) return slswConfig;

  return null;
}

export function defaultLoginConfigPath(options: PathOptions = {}): string {
  return path.join(slsbUserDir(options), "login.json");
}

export function sessionPath(options: PathOptions = {}): string {
  return path.join(slsbUserDir(options), "session.json");
}

export function fallbackSessionPath(options: PathOptions = {}): string {
  return path.join(slswUserDir(options), "session.json");
}

export function chromeProfilePath(options: PathOptions = {}): string {
  const slsbProfile = path.join(slsbUserDir(options), "chrome-profile");
  if (fs.existsSync(slsbProfile)) return slsbProfile;
  const slswProfile = path.join(slswUserDir(options), "chrome-profile");
  if (fs.existsSync(slswProfile)) return slswProfile;
  return slsbProfile;
}

export function ensureSlsbUserDir(options: PathOptions = {}): string {
  const dir = slsbUserDir(options);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
