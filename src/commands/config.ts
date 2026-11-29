import { resolveConfigPath } from "../config/config";
import { removeProfile } from "../config/edit";
import { ConfigError, UsageError } from "../errors";

export interface ConfigCommandOptions {
  args: string[];
  configPath?: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export interface ConfigCommandResult {
  data: Record<string, unknown>;
  message: string;
}

export function runConfigCommand(options: ConfigCommandOptions): ConfigCommandResult {
  const { args } = options;
  const action = args[0];

  if (!action) {
    throw new UsageError(
      "Usage: slsb config <path|remove-profile> ..."
    );
  }

  const configPath = resolveConfigPath({
    configPath: options.configPath,
    env: options.env,
    cwd: options.cwd,
    homeDir: options.homeDir,
    platform: options.platform,
  });

  if (!configPath) {
    throw new ConfigError(
      "No config file found. Create slsb.config.json or set SLSB_CONFIG."
    );
  }

  switch (action) {
    case "path": {
      if (args.length !== 1) {
        throw new UsageError("Usage: slsb config path");
      }
      return {
        data: { ok: true, command: "config", action: "path", configPath },
        message: configPath,
      };
    }

    case "remove-profile": {
      if (args.length !== 2) {
        throw new UsageError("Usage: slsb config remove-profile <profile>");
      }
      const [, profile] = args;
      const result = removeProfile(configPath, profile);
      const remaining = result.remainingProfiles;

      return {
        data: {
          ok: true,
          command: "config",
          action: "remove-profile",
          configPath,
          profile,
          remainingProfiles: remaining,
          defaultProfile: result.defaultProfile,
        },
        message:
          `Removed profile "${profile}". ` +
          `Remaining profiles: ${remaining.length > 0 ? remaining.join(", ") : "(none)"}.` +
          (result.defaultProfile ? ` Default profile: ${result.defaultProfile}.` : ""),
      };
    }

    default:
      throw new UsageError(
        `Unknown config action "${action}". Use path or remove-profile.`
      );
  }
}
