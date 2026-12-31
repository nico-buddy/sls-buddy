import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { writeAuditLog, type AuditEntry } from "./audit";
import { loadLoginConfig, type LoginConfig } from "./auth/login-config";
import type { LoginResult } from "./auth/login";
import { resolveAuthMode } from "./auth/mode";
import type { PathOptions } from "./auth/paths";
import { runConfigCommand } from "./commands/config";
import { runDoctorCommand } from "./commands/doctor";
import { runLogstoresCommand } from "./commands/logstores";
import { runProfileCommand } from "./commands/profile";
import { runQueryCommand } from "./commands/query";
import type { CommandContext, CommandResult } from "./commands/types";
import {
  loadConfig,
  OUTPUT_FORMATS,
  type ConfigOverrides,
  type OutputFormat,
  type ResolvedConfig,
} from "./config/config";
import {
  ConfigError,
  UsageError,
  describeError,
  errorCodeFor,
  exitCodeFor,
} from "./errors";
import { resolveFormat, type ResolvedFormat, type SuccessEnvelope } from "./output/envelope";
import { renderSuccess } from "./output/format";
import {
  createConsoleSlsClient,
  ensureConsoleSession,
  loginExclusive,
} from "./console-client";
import { createSlsClient, type SlsClient } from "./sls-client";
import { VERSION } from "./version";

const COMMANDS = new Set(["query", "logstores", "doctor", "config", "profile", "login"]);
const QUERY_COMMANDS = new Set(["query"]);

interface CliValues {
  profile?: string;
  config?: string;
  logstore?: string;
  format?: string;
  from?: string;
  to?: string;
  line?: string;
  offset?: string;
  reverse?: string;
  topic?: string;
  file?: string;
  "no-truncate"?: boolean;
  "audit-log"?: string;
  auth?: string;
  verbose?: boolean;
  help?: boolean;
  version?: boolean;
}

export interface CliDeps {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  stdin?: NodeJS.ReadableStream;
  stdoutIsTTY?: boolean;
  stdinIsTTY?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  slsFactory?: (config: ResolvedConfig) => SlsClient;
  loginFn?: (config: LoginConfig, options?: PathOptions) => Promise<LoginResult | unknown>;
  loginConfig?: LoginConfig;
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const started = Date.now();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const stdin = deps.stdin ?? process.stdin;
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const stdoutIsTTY = deps.stdoutIsTTY ?? Boolean(process.stdout.isTTY);
  const stdinIsTTY = deps.stdinIsTTY ?? Boolean(process.stdin.isTTY);

  let values: CliValues = {};
  let command = "slsb";
  let config: ResolvedConfig | undefined;
  let format: ResolvedFormat = stdoutIsTTY ? "table" : "json";
  let logstore: string | null = null;
  let executedQuery: string | undefined;

  try {
    const parsed = parseCliArgs(argv);
    values = parsed.values;
    const positionals = parsed.positionals;

    if (values.format !== undefined && !isOutputFormat(values.format)) {
      throw new UsageError(`--format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
    }
    format = resolveFormat(
      (values.format as OutputFormat | undefined) ?? envFormat(env) ?? "auto",
      stdoutIsTTY
    );

    if (values.version) {
      stdout.write(`slsb ${VERSION}\n`);
      return 0;
    }

    const requestedCommand = positionals[0];
    if (!requestedCommand || values.help || requestedCommand === "help") {
      stdout.write(`${HELP}\n`);
      return 0;
    }

    command = requestedCommand;
    if (!COMMANDS.has(command)) {
      throw new UsageError(`Unknown command "${command}"`);
    }

    const args = positionals.slice(1);
    validateCommandOptions(command, args, values);

    const line = positiveInteger(values.line, "--line");
    const offset = positiveInteger(values.offset, "--offset");

    if (!deps.env) {
      loadDotEnv(cwd);
    }

    const pathOptions: PathOptions = {
      env,
      cwd,
      homeDir: deps.homeDir,
      platform: deps.platform,
    };
    const auth = resolveAuthMode(values.auth, { ...pathOptions, configPath: values.config });

    if (command === "login") {
      const loginConfig = deps.loginConfig ?? loadLoginConfig({ ...pathOptions, requirePassword: true });
      const result = (await loginExclusive({
        ...pathOptions,
        stderr,
        loginConfig,
        loginFn: deps.loginFn,
      })) as LoginResult;
      const durationMs = Date.now() - started;
      if (format === "json") {
        stdout.write(
          `${JSON.stringify(
            {
              ok: true,
              command: "login",
              accountType: result.accountType,
              username: result.username,
              cookieCount: result.cookieCount,
              sessionFile: result.sessionFile,
              durationMs,
            },
            null,
            2
          )}\n`
        );
      } else {
        stdout.write(`Logged in as ${result.username}. Session: ${result.sessionFile}\n`);
      }
      return 0;
    }

    if (command === "config" || command === "profile") {
      format = resolveFormat(
        (values.format as OutputFormat | undefined) ?? envFormat(env) ?? "auto",
        stdoutIsTTY
      );
      const options = {
        args,
        configPath: values.config,
        env,
        cwd,
        homeDir: deps.homeDir,
        platform: deps.platform,
      };
      const result =
        command === "config"
          ? runConfigCommand(options)
          : runProfileCommand(options);
      const durationMs = Date.now() - started;

      if (format === "json") {
        stdout.write(`${JSON.stringify({ ...result.data, durationMs }, null, 2)}\n`);
      } else {
        stdout.write(`${result.message}\n`);
      }
      return 0;
    }

    const overrides: ConfigOverrides = {
      configPath: values.config,
      profile: values.profile,
      logstore: values.logstore,
      line,
      format: values.format as OutputFormat | undefined,
      auditLog: values["audit-log"],
    };

    config = loadConfig(overrides, {
      env,
      cwd,
      homeDir: deps.homeDir,
      platform: deps.platform,
      requireExplicitProfile: true,
      requireAccessKey: auth === "ak",
      auth,
    });
    format = resolveFormat(config.output.format, stdoutIsTTY);

    logstore = values.logstore ?? config.profile.defaultLogstore ?? null;

    if (QUERY_COMMANDS.has(command)) {
      executedQuery = await resolveQueryInput(
        args,
        values.file,
        stdin,
        stdinIsTTY,
        cwd
      );
    }

    let sessionError: unknown;
    let sls: SlsClient;
    if (deps.slsFactory) {
      sls = deps.slsFactory(config);
    } else if (auth === "web") {
      try {
        const ensureOptions = {
          ...pathOptions,
          stderr,
          loginFn: deps.loginFn,
          loginConfig: deps.loginConfig,
        };
        const session = await ensureConsoleSession(ensureOptions);
        sls = createConsoleSlsClient(session, () =>
          ensureConsoleSession({ ...ensureOptions, refreshToken: true })
        );
      } catch (err) {
        if (command !== "doctor") throw err;
        sessionError = err;
        sls = {
          getLogs: async () => {
            throw err;
          },
          listLogStores: async () => {
            throw err;
          },
        };
      }
    } else {
      sls = defaultSlsFactory(config);
    }

    const ctx: CommandContext = { config, sls, logstore, sessionError };
    const result = await executeCommand(ctx, command, executedQuery, values, line, offset);

    for (const warning of result.warnings ?? []) {
      stderr.write(`warning: ${warning}\n`);
    }

    const durationMs = Date.now() - started;
    // A doctor run that finds problems still completed, but it is not a
    // successful check: mark it not-ok so the envelope, the audit record and
    // the exit code all agree.
    const ok = !result.exitCode;
    const envelope: SuccessEnvelope = {
      ok,
      command,
      profile: config.profile.name,
      query: result.query,
      summary: result.summary,
      logs: result.logs,
      logstores: result.logstores,
      healthy: result.healthy,
      checks: result.checks,
      truncated: result.truncated || undefined,
      warnings: result.warnings && result.warnings.length > 0 ? result.warnings : undefined,
      durationMs,
    };

    const text = renderSuccess(envelope, format, {
      maxColWidth: config.output.maxColWidth,
    });
    if (text.length > 0) stdout.write(`${text}\n`);

    await maybeAudit(
      config,
      {
        ts: new Date().toISOString(),
        profile: config.profile.name,
        logstore,
        command,
        query: result.query?.keyword ?? executedQuery,
        ok,
        rowCount: result.query?.count ?? result.logstores?.length,
        durationMs,
      },
      stderr
    );

    return result.exitCode ?? 0;
  } catch (err) {
    const durationMs = Date.now() - started;
    const code = errorCodeFor(err);
    const reason = describeError(err);

    if (config) {
      await maybeAudit(
        config,
        {
          ts: new Date().toISOString(),
          profile: config.profile.name,
          logstore,
          command,
          query: executedQuery,
          ok: false,
          code,
          durationMs,
        },
        stderr
      );
    }

    if (format === "json") {
      stdout.write(
        `${JSON.stringify({ ok: false, command, code, reason, durationMs }, null, 2)}\n`
      );
    } else {
      stderr.write(`slsb: ${reason}\n`);
      if (err instanceof UsageError) {
        stderr.write("Run 'slsb --help' for usage.\n");
      }
    }

    if (values.verbose && err instanceof Error && err.stack) {
      stderr.write(`${err.stack}\n`);
    }

    return exitCodeFor(err);
  }
}

function parseCliArgs(argv: string[]): { values: CliValues; positionals: string[] } {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        profile: { type: "string", short: "p" },
        config: { type: "string", short: "c" },
        logstore: { type: "string", short: "l" },
        format: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        line: { type: "string" },
        offset: { type: "string" },
        reverse: { type: "string" },
        topic: { type: "string" },
        file: { type: "string", short: "f" },
        "no-truncate": { type: "boolean" },
        "audit-log": { type: "string" },
        auth: { type: "string" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "V" },
      },
    });

    return { values: parsed.values as CliValues, positionals: parsed.positionals };
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

function validateCommandOptions(
  command: string,
  args: string[],
  values: CliValues
): void {
  if (command === "login") {
    if (args.length > 0) {
      throw new UsageError(`Unexpected arguments: ${args.join(" ")}`);
    }
    return;
  }

  if (command === "config" || command === "profile") {
    if (values.profile !== undefined) {
      throw new UsageError(
        `--profile is not valid for ${command}; pass the profile as an argument`
      );
    }
    if (
      values.logstore !== undefined ||
      values.from !== undefined ||
      values.to !== undefined ||
      values.line !== undefined ||
      values.offset !== undefined ||
      values.reverse !== undefined ||
      values.topic !== undefined ||
      values.file !== undefined ||
      values["audit-log"] !== undefined
    ) {
      throw new UsageError(
        `--logstore/--from/--to/--line/--offset/--reverse/--topic/--file/--audit-log are not valid for ${command}`
      );
    }
    if (args.length === 0) {
      throw new UsageError(
        command === "config"
          ? "Usage: slsb config <path|remove-profile> ..."
          : "Usage: slsb profile list"
      );
    }
    return;
  }

  const isQueryCommand = QUERY_COMMANDS.has(command);

  if (values.file !== undefined && !isQueryCommand) {
    throw new UsageError("--file is only valid for query");
  }
  if (values.from !== undefined && !isQueryCommand) {
    throw new UsageError("--from is only valid for query");
  }
  if (values.to !== undefined && !isQueryCommand) {
    throw new UsageError("--to is only valid for query");
  }
  if (values.line !== undefined && !isQueryCommand) {
    throw new UsageError("--line is only valid for query");
  }
  if (values.offset !== undefined && !isQueryCommand) {
    throw new UsageError("--offset is only valid for query");
  }
  if (values.reverse !== undefined && !isQueryCommand) {
    throw new UsageError("--reverse is only valid for query");
  }
  if (values.topic !== undefined && !isQueryCommand) {
    throw new UsageError("--topic is only valid for query");
  }
  if (values["no-truncate"] && !isQueryCommand) {
    throw new UsageError("--no-truncate is only valid for query");
  }

  if (isQueryCommand && args.length > 1) {
    throw new UsageError(`Unexpected arguments: ${args.slice(1).join(" ")}`);
  }
  if ((command === "logstores" || command === "doctor") && args.length > 0) {
    throw new UsageError(`Unexpected arguments: ${args.join(" ")}`);
  }
}

async function resolveQueryInput(
  args: string[],
  file: string | undefined,
  stdin: NodeJS.ReadableStream,
  stdinIsTTY: boolean,
  cwd: string
): Promise<string> {
  if (file !== undefined && args.length > 0) {
    throw new UsageError("Use either --file or a query argument, not both");
  }

  let query: string;
  // Only --file makes an empty query an error; otherwise an empty value means
  // "browse with the profile's default query" instead of erroring.
  let fromFile = false;

  if (file !== undefined) {
    const filePath = path.resolve(cwd, file);
    fromFile = true;
    try {
      query = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      throw new UsageError(
        `Failed to read query file ${filePath}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  } else if (args.length === 1 && args[0] !== "-") {
    query = args[0];
  } else if (args.length === 1 || !stdinIsTTY) {
    query = await readStream(stdin);
  } else {
    query = "";
  }

  query = query.replace(/^\uFEFF/, "").trim();
  if (!query && fromFile) {
    throw new UsageError("Query file is empty");
  }
  return query;
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function executeCommand(
  ctx: CommandContext,
  command: string,
  query: string | undefined,
  values: CliValues,
  line: number | undefined,
  offset: number | undefined
): Promise<CommandResult> {
  switch (command) {
    case "query":
      return runQueryCommand(ctx, {
        query: query!,
        logstore: ctx.logstore,
        from: values.from,
        to: values.to,
        line,
        offset,
        reverse: values.reverse !== undefined ? parseBoolean(values.reverse, "--reverse") : undefined,
        topic: values.topic,
        noTruncate: Boolean(values["no-truncate"]),
      });
    case "logstores":
      return runLogstoresCommand(ctx);
    case "doctor":
      return runDoctorCommand(ctx);
    default:
      throw new UsageError(`Unknown command "${command}"`);
  }
}

function defaultSlsFactory(config: ResolvedConfig): SlsClient {
  return createSlsClient(config.profile);
}

function loadDotEnv(cwd: string): void {
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    throw new ConfigError(
      `Failed to load ${envPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function envFormat(env: NodeJS.ProcessEnv): OutputFormat | undefined {
  const value = env.SLSB_FORMAT;
  return value && isOutputFormat(value) ? value : undefined;
}

function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

function positiveInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return Number(value);
}

function parseBoolean(value: string, flag: string): boolean {
  const normalized = value.toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new UsageError(`${flag} must be a boolean (true/false)`);
}

async function maybeAudit(
  config: ResolvedConfig,
  entry: AuditEntry,
  stderr: NodeJS.WritableStream
): Promise<void> {
  if (!config.audit.enabled || !config.audit.path) return;
  const warning = await writeAuditLog(config.audit.path, entry);
  if (warning) stderr.write(`warning: ${warning}\n`);
}

const HELP = `slsb — Aliyun SLS (Log Service) query CLI for humans and AI agents

Usage:
  slsb <command> [arguments] [options]

Commands:
  login                Log in with the RAM user and save a web session
                       query/logstores/doctor also log in automatically when needed
  query <keyword|->    Query SLS logs (pass query string, - for stdin, or --file)
  logstores            List all logstores under the configured SLS project
  doctor               Check config, connectivity and logstore access
  profile list         List configured profiles (no secrets shown)
  config <action>      Manage slsb.config.json

Config actions:
  slsb config path
  slsb config remove-profile <profile>

Query input:
  Pass the SLS query as an argument, use - for stdin, or use -f/--file.
  When stdin is piped, query reads from it.

Options:
  -p, --profile <name>    Environment profile (required when config defines profiles)
  -c, --config <path>     Config file
  -l, --logstore <name>   Target logstore (overrides defaultLogstore)
  -f, --file <path>       Read query from a file
      --from <time>       Start time (yyyy-MM-dd | yyyy-MM-dd HH:mm:ss | unix seconds)
      --to <time>         End time (same format as --from)
      --line <n>          Max lines to return (1-100, default: 20)
      --offset <n>        Pagination offset
      --reverse <bool>    Newest first (true, default) or oldest first (false)
      --topic <string>    SLS topic filter
      --format <fmt>      auto|table|json (default: auto)
      --no-truncate       Return full log fields (may be very large)
      --audit-log <path>  Append a JSONL audit record
      --auth <mode>       ak|web (overrides config.auth; default: config.auth or ak)
  -v, --verbose           Print stack traces
  -h, --help              Show this help
  -V, --version           Show version

Exit codes:
  0 ok | 1 error | 2 usage/config | 3 SLS error | 4 connection error | 130 interrupted

Config discovery:
  --config > $SLSB_CONFIG > ./slsb.config.json > user config
  User config: %APPDATA%\\slsb\\config.json (Windows) or ~/.config/slsb/config.json
  Login config: $SLSB_LOGIN_CONFIG > $SLSW_CONFIG > ./slsb.login.json > ./slsw.config.json
                > %APPDATA%\\slsb\\login.json > %APPDATA%\\slsw\\config.json

Environment:
  SLSB_PROFILE, SLSB_ENDPOINT, SLSB_ACCESS_KEY_ID, SLSB_ACCESS_KEY_SECRET,
  SLSB_PROJECT, SLSB_DEFAULT_LOGSTORE, SLSB_DEFAULT_LINE, SLSB_FORMAT
  SLSB_PASSWORD, SLSB_MFA_SECRET, SLSW_PASSWORD, SLSW_MFA_SECRET
  Legacy aliases: SLS_ENDPOINT, SLS_ACCESS_KEY_ID, SLS_ACCESS_KEY_SECRET,
  SLS_PROJECT, SLS_SECURITY_TOKEN, SLS_DEFAULT_LOGSTORE, SLS_DEFAULT_LINE, SLS_DEFAULT_QUERY
  .env in the current directory is loaded automatically

Examples:
  slsb login
  slsb profile list
  slsb query "54K292" --profile pro-web --from 2026-10-01
  slsb query "GET" --profile sit-ingress --from "2026-11-04 10:00:00" --to "2026-11-04 11:00:00"
  echo "healthCode 30005" | slsb query - --profile pro-web
  slsb query -f query.txt --format json --profile pro-web
  slsb logstores --profile pro-web
  slsb doctor --profile pro-web
  slsb config path`;
