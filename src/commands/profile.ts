import { DEFAULT_LINE, resolveConfigPath } from "../config/config";
import { listProfiles, type ListProfilesResult } from "../config/edit";
import { ConfigError, UsageError } from "../errors";

export interface ProfileCommandOptions {
  args: string[];
  configPath?: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export interface ProfileCommandResult {
  data: Record<string, unknown>;
  message: string;
}

export function runProfileCommand(options: ProfileCommandOptions): ProfileCommandResult {
  const action = options.args[0];

  if (!action) {
    throw new UsageError("Usage: slsb profile <list>");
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
    case "list": {
      if (options.args.length !== 1) {
        throw new UsageError("Usage: slsb profile list");
      }
      const result = listProfiles(configPath);

      return {
        data: {
          ok: true,
          command: "profile",
          action: "list",
          ...result,
        },
        message: formatProfiles(result),
      };
    }

    default:
      throw new UsageError(`Unknown profile action "${action}". Use list.`);
  }
}

function formatProfiles(result: ListProfilesResult): string {
  const headers = [
    "PROFILE",
    "DEFAULT",
    "ENDPOINT",
    "PROJECT",
    "LOGSTORE",
    "LINE",
  ];
  const rows = result.profiles.map((profile) => [
    profile.name,
    profile.default ? "*" : "",
    profile.endpoint ?? "-",
    profile.project ?? "-",
    profile.defaultLogstore ?? "-",
    profile.defaultLine === null ? `${DEFAULT_LINE} (default)` : String(profile.defaultLine),
  ]);
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => row[index].length))
  );
  const formatRow = (cells: string[]): string =>
    cells
      .map((cell, index) => cell.padEnd(widths[index]))
      .join("  ")
      .trimEnd();

  return [
    `Config: ${result.configPath}`,
    `Default profile: ${result.defaultProfile ?? "(none)"}`,
    "",
    formatRow(headers),
    formatRow(widths.map((width) => "-".repeat(width))),
    ...rows.map(formatRow),
  ].join("\n");
}
