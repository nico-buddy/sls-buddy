import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError } from "../errors";

export type OutputFormat = "auto" | "table" | "json";

export const OUTPUT_FORMATS: readonly OutputFormat[] = ["auto", "table", "json"];

export interface OutputSettings {
  format: OutputFormat;
  maxColWidth: number;
}

export interface AuditSettings {
  enabled: boolean;
  path: string | null;
}

export interface ResolvedProfile {
  name: string;
  endpoint: string;
  project: string;
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string | null;
  defaultLogstore: string | null;
  defaultLine: number;
  defaultQuery: string;
}

export type AuthMode = "ak" | "web";

export interface ResolvedConfig {
  profile: ResolvedProfile;
  output: OutputSettings;
  audit: AuditSettings;
  configPath: string | null;
  auth: AuthMode;
}

export interface ConfigOverrides {
  configPath?: string;
  profile?: string;
  logstore?: string;
  line?: number;
  format?: OutputFormat;
  auditLog?: string;
}

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  requireExplicitProfile?: boolean;
  requireAccessKey?: boolean;
  auth?: AuthMode;
}

export interface ConfigPathOptions extends LoadConfigOptions {
  configPath?: string;
}

interface ProfileFile {
  endpoint?: unknown;
  project?: unknown;
  accessKeyId?: unknown;
  accessKeySecret?: unknown;
  accessKeySecretEnv?: unknown;
  securityToken?: unknown;
  securityTokenEnv?: unknown;
  defaultLogstore?: unknown;
  defaultLine?: unknown;
  defaultQuery?: unknown;
}

interface ConfigFile {
  auth?: unknown;
  defaultProfile?: unknown;
  profiles?: unknown;
  output?: unknown;
  audit?: unknown;
}

export const DEFAULT_LINE = 20;
const DEFAULT_QUERY = "*";

export function loadConfig(
  overrides: ConfigOverrides = {},
  options: LoadConfigOptions = {}
): ResolvedConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  const configPath = resolveConfigPath({
    configPath: overrides.configPath,
    env,
    cwd,
    homeDir,
    platform,
  });
  const file = configPath ? readConfigFile(configPath) : {};

  const output = resolveOutputSettings(file, env, overrides);
  const configDir = configPath ? path.dirname(configPath) : cwd;
  const audit = resolveAuditSettings(file, env, overrides, configDir, cwd);
  const requireAccessKey = options.requireAccessKey ?? options.auth !== "web";
  const profile = resolveProfile(
    file,
    overrides,
    env,
    configDir,
    options.requireExplicitProfile ?? false,
    requireAccessKey
  );

  return { profile, output, audit, configPath, auth: options.auth ?? (requireAccessKey ? "ak" : "web") };
}

/** Read top-level auth from the discovered config file. Missing means unset. */
export function readConfiguredAuth(options: ConfigPathOptions = {}): AuthMode | undefined {
  const configPath = resolveConfigPath(options);
  if (!configPath) return undefined;
  const file = readConfigFile(configPath);
  if (file.auth === undefined || file.auth === null || file.auth === "") return undefined;
  const raw = String(file.auth).trim().toLowerCase();
  if (raw === "ak") return "ak";
  if (raw === "web" || raw === "console") return "web";
  throw new ConfigError(`Config auth must be "ak" or "web"`);
}

/** Locate the config file without requiring credentials. */
export function resolveConfigPath(options: ConfigPathOptions = {}): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  return discoverConfigPath(options.configPath, env, cwd, homeDir, platform);
}

function discoverConfigPath(
  explicit: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd: string,
  homeDir: string,
  platform: NodeJS.Platform
): string | null {
  if (explicit) {
    const resolved = path.resolve(cwd, explicit);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file not found: ${resolved}`);
    }
    return resolved;
  }

  if (env.SLSB_CONFIG) {
    const resolved = path.resolve(cwd, env.SLSB_CONFIG);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file from SLSB_CONFIG not found: ${resolved}`);
    }
    return resolved;
  }

  const local = path.join(cwd, "slsb.config.json");
  if (fs.existsSync(local)) return local;

  const userConfig =
    platform === "win32"
      ? path.join(env.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "slsb", "config.json")
      : path.join(env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"), "slsb", "config.json");

  return fs.existsSync(userConfig) ? userConfig : null;
}

function readConfigFile(filePath: string): ConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Failed to parse config file ${filePath}: ${message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${filePath} must contain a single JSON object`);
  }

  return parsed as ConfigFile;
}

function resolveProfile(
  file: ConfigFile,
  overrides: ConfigOverrides,
  env: NodeJS.ProcessEnv,
  _configDir: string,
  requireExplicitProfile: boolean,
  requireAccessKey: boolean
): ResolvedProfile {
  const profiles = asObject(file.profiles, "profiles");
  const hasProfiles = profiles !== undefined && Object.keys(profiles).length > 0;

  const explicitProfile = overrides.profile ?? envString(env, "SLSB_PROFILE") ?? envString(env, "SLS_PROFILE");

  if (hasProfiles && requireExplicitProfile && !explicitProfile) {
    const names = Object.keys(profiles!);
    throw new ConfigError(
      `No profile specified. Use --profile <name> or set SLSB_PROFILE. ` +
        `Available profiles (${names.length}): ${summarizeProfileNames(names)}. ` +
        `Run "slsb profile list" for details.`
    );
  }

  const requested =
    explicitProfile ??
    (typeof file.defaultProfile === "string" ? file.defaultProfile : undefined);

  if (!hasProfiles && requested && requested !== "default") {
    throw new ConfigError(`Unknown profile "${requested}": the config file defines no profiles`);
  }

  const profileName = requested ?? (hasProfiles ? Object.keys(profiles!)[0] : "default");

  let fileProfile: ProfileFile = {};
  if (hasProfiles) {
    const entry = profiles![profileName];
    if (entry === undefined || entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ConfigError(`Unknown profile "${profileName}" in config file`);
    }
    fileProfile = entry as ProfileFile;
  }

  const endpoint =
    envString(env, "SLSB_ENDPOINT") ??
    envString(env, "SLS_ENDPOINT") ??
    asString(fileProfile.endpoint, `profiles.${profileName}.endpoint`) ??
    "";

  if (!endpoint) {
    throw new ConfigError(
      `Missing SLS endpoint. Set profiles.${profileName}.endpoint, SLSB_ENDPOINT, or SLS_ENDPOINT.`
    );
  }

  const project =
    envString(env, "SLSB_PROJECT") ??
    envString(env, "SLS_PROJECT") ??
    asString(fileProfile.project, `profiles.${profileName}.project`) ??
    "";

  if (!project) {
    throw new ConfigError(
      `Missing SLS project. Set profiles.${profileName}.project, SLSB_PROJECT, or SLS_PROJECT.`
    );
  }

  const accessKeyId =
    envString(env, "SLSB_ACCESS_KEY_ID") ??
    envString(env, "SLS_ACCESS_KEY_ID") ??
    asString(fileProfile.accessKeyId, `profiles.${profileName}.accessKeyId`) ??
    "";

  if (requireAccessKey && !accessKeyId) {
    throw new ConfigError(
      `Missing SLS access key ID. Set profiles.${profileName}.accessKeyId, SLSB_ACCESS_KEY_ID, or SLS_ACCESS_KEY_ID.`
    );
  }

  const accessKeySecretEnv = asString(
    fileProfile.accessKeySecretEnv,
    `profiles.${profileName}.accessKeySecretEnv`
  );
  const accessKeySecretFromEnv = accessKeySecretEnv ? env[accessKeySecretEnv] : undefined;
  if (
    requireAccessKey &&
    accessKeySecretEnv &&
    accessKeySecretFromEnv === undefined &&
    env.SLSB_ACCESS_KEY_SECRET === undefined &&
    env.SLS_ACCESS_KEY_SECRET === undefined &&
    fileProfile.accessKeySecret === undefined
  ) {
    throw new ConfigError(
      `Environment variable ${accessKeySecretEnv} referenced by profiles.${profileName}.accessKeySecretEnv is not set`
    );
  }

  const accessKeySecret =
    accessKeySecretFromEnv ??
    envString(env, "SLSB_ACCESS_KEY_SECRET") ??
    envString(env, "SLS_ACCESS_KEY_SECRET") ??
    asString(fileProfile.accessKeySecret, `profiles.${profileName}.accessKeySecret`) ??
    "";

  if (requireAccessKey && !accessKeySecret) {
    throw new ConfigError(
      `Missing SLS access key secret. Set profiles.${profileName}.accessKeySecretEnv, SLSB_ACCESS_KEY_SECRET, or SLS_ACCESS_KEY_SECRET.`
    );
  }

  const securityTokenEnv = asString(
    fileProfile.securityTokenEnv,
    `profiles.${profileName}.securityTokenEnv`
  );
  const securityToken =
    (securityTokenEnv ? envString(env, securityTokenEnv) : undefined) ??
    envString(env, "SLSB_SECURITY_TOKEN") ??
    envString(env, "SLS_SECURITY_TOKEN") ??
    null;

  const defaultLogstore =
    envString(env, "SLSB_DEFAULT_LOGSTORE") ??
    envString(env, "SLS_DEFAULT_LOGSTORE") ??
    asString(fileProfile.defaultLogstore, `profiles.${profileName}.defaultLogstore`) ??
    null;

  const defaultLine = toInteger(
    env.SLSB_DEFAULT_LINE ?? env.SLS_DEFAULT_LINE ?? fileProfile.defaultLine ?? DEFAULT_LINE,
    `profiles.${profileName}.defaultLine`
  );
  if (defaultLine < 1 || defaultLine > 100) {
    throw new ConfigError(`profiles.${profileName}.defaultLine must be between 1 and 100`);
  }

  const defaultQuery =
    envString(env, "SLSB_DEFAULT_QUERY") ??
    envString(env, "SLS_DEFAULT_QUERY") ??
    asString(fileProfile.defaultQuery, `profiles.${profileName}.defaultQuery`) ??
    DEFAULT_QUERY;

  return {
    name: profileName,
    endpoint: normalizeEndpoint(endpoint),
    project,
    accessKeyId,
    accessKeySecret,
    securityToken,
    defaultLogstore,
    defaultLine,
    defaultQuery,
  };
}

// Keeps the "no profile specified" error readable once many environments
// (pro-, sit-, sit2-, dev-, uat-) are configured: print prod profiles inline
// and collapse the rest behind a count.
function summarizeProfileNames(names: string[]): string {
  const prod = names.filter((name) => name.startsWith("pro-"));
  const rest = names.filter((name) => !name.startsWith("pro-"));

  if (rest.length === 0) return names.join(", ");

  const envs = [...new Set(rest.map((name) => name.split("-")[0]))].join("/");
  return `${prod.join(", ")}${prod.length > 0 ? " " : ""}(+ ${rest.length} non-prod: ${envs})`;
}

function normalizeEndpoint(raw: string): string {
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function resolveOutputSettings(
  file: ConfigFile,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): OutputSettings {
  const output = asObject(file.output, "output") ?? {};
  const rawFormat = overrides.format ?? envString(env, "SLSB_FORMAT") ?? output.format ?? "auto";

  if (typeof rawFormat !== "string" || !OUTPUT_FORMATS.includes(rawFormat as OutputFormat)) {
    throw new ConfigError(`output.format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
  }

  const maxColWidth = toInteger(
    env.SLSB_MAX_COL_WIDTH ?? output.maxColWidth ?? 60,
    "output.maxColWidth"
  );
  if (maxColWidth < 4) {
    throw new ConfigError("output.maxColWidth must be >= 4");
  }

  return { format: rawFormat as OutputFormat, maxColWidth };
}

function resolveAuditSettings(
  file: ConfigFile,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides,
  configDir: string,
  cwd: string
): AuditSettings {
  const audit = asObject(file.audit, "audit") ?? {};

  const overridePath = overrides.auditLog ?? envString(env, "SLSB_AUDIT_LOG");
  const configuredPath = asString(audit.path, "audit.path") ?? null;

  // CLI/env overrides are cwd-relative (that is what the user typed); a path
  // from the config file is relative to that file, so the log stays put no
  // matter which directory the CLI is invoked from.
  let pathValue: string | null = null;
  if (overridePath) {
    pathValue = path.resolve(cwd, overridePath);
  } else if (configuredPath) {
    pathValue = path.isAbsolute(configuredPath)
      ? configuredPath
      : path.resolve(configDir, configuredPath);
  }

  const explicitEnabled = audit.enabled;
  if (explicitEnabled !== undefined && typeof explicitEnabled !== "boolean") {
    throw new ConfigError("audit.enabled must be a boolean");
  }
  if (explicitEnabled === true && !pathValue) {
    throw new ConfigError("audit.enabled is true but audit.path is not set");
  }

  const enabled = overridePath
    ? true
    : explicitEnabled === false
      ? false
      : Boolean(pathValue);

  return {
    enabled: enabled && Boolean(pathValue),
    path: pathValue,
  };
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : value;
}

function asObject(value: unknown, field: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ConfigError(`${field} must be a string`);
  }
  return value;
}

function toInteger(value: unknown, field: string): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) {
    throw new ConfigError(`${field} must be an integer (got ${JSON.stringify(value)})`);
  }
  return parsed;
}
