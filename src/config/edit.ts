import fs from "node:fs";
import { ConfigError } from "../errors";

export interface RemoveProfileResult {
  configPath: string;
  profile: string;
  remainingProfiles: string[];
  defaultProfile: string | null;
}

export interface ProfileSummary {
  name: string;
  endpoint: string | null;
  project: string | null;
  defaultLogstore: string | null;
  defaultLine: number | null;
  default: boolean;
}

export interface ListProfilesResult {
  configPath: string;
  defaultProfile: string | null;
  profiles: ProfileSummary[];
}

export function listProfiles(configPath: string): ListProfilesResult {
  const config = readConfig(configPath);
  const profiles = requireProfiles(config);
  const defaultProfile =
    typeof config.defaultProfile === "string" ? config.defaultProfile : null;

  const summaries = Object.keys(profiles)
    .sort()
    .map((name): ProfileSummary => {
      const profile = profiles[name];
      if (profile === null || typeof profile !== "object" || Array.isArray(profile)) {
        throw new ConfigError(`profiles.${name} must be an object`);
      }

      return {
        name,
        endpoint: typeof profile.endpoint === "string" ? profile.endpoint : null,
        project: typeof profile.project === "string" ? profile.project : null,
        defaultLogstore:
          typeof profile.defaultLogstore === "string" ? profile.defaultLogstore : null,
        defaultLine: typeof profile.defaultLine === "number" ? profile.defaultLine : null,
        default: name === defaultProfile,
      };
    });

  return { configPath, defaultProfile, profiles: summaries };
}

export function removeProfile(
  configPath: string,
  profileName: string
): RemoveProfileResult {
  const config = readConfig(configPath);
  const profiles = requireProfiles(config);

  if (!Object.prototype.hasOwnProperty.call(profiles, profileName)) {
    throw new ConfigError(`Unknown profile "${profileName}"`);
  }

  delete profiles[profileName];

  const remainingProfiles = Object.keys(profiles);
  if (
    typeof config.defaultProfile === "string" &&
    !remainingProfiles.includes(config.defaultProfile)
  ) {
    if (remainingProfiles.length > 0) {
      config.defaultProfile = remainingProfiles[0];
    } else {
      delete config.defaultProfile;
    }
  }

  writeConfig(configPath, config);

  return {
    configPath,
    profile: profileName,
    remainingProfiles,
    defaultProfile:
      typeof config.defaultProfile === "string" ? config.defaultProfile : null,
  };
}

function readConfig(filePath: string): Record<string, any> {
  let raw: string;

  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new ConfigError(
      `Failed to read config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(
      `Failed to parse config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${filePath} must contain a single JSON object`);
  }

  return parsed as Record<string, any>;
}

function writeConfig(filePath: string, config: Record<string, any>): void {
  let mode = 0o600;
  try {
    mode = fs.statSync(filePath).mode & 0o777;
  } catch {
    // keep the restrictive default
  }
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;

  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      mode,
    });
    try {
      fs.chmodSync(tempPath, mode);
    } catch {
      // chmod is not meaningful on every platform/filesystem
    }
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // ignore cleanup failures
    }
    throw new ConfigError(
      `Failed to write config file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function requireProfiles(config: Record<string, any>): Record<string, any> {
  const profiles = config.profiles;
  if (profiles === null || typeof profiles !== "object" || Array.isArray(profiles)) {
    throw new ConfigError("Config file has no profiles object");
  }
  return profiles;
}
