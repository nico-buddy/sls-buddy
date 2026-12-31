export type ErrorCode =
  | "TIMEOUT"
  | "CONNECTION"
  | "CONFIG"
  | "USAGE"
  | "LOGIN"
  | "SLS"
  | "UNKNOWN";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class SlsError extends Error {
  code = "sls_console";
  constructor(message: string) {
    super(message);
    this.name = "SlsError";
  }
}

export class ConnectionError extends Error {
  code = "ECONNRESET";
  constructor(message: string) {
    super(message);
    this.name = "ConnectionError";
  }
}

/** RAM web login failed (bad credentials, MFA needed, captcha, timeout...). */
export class LoginError extends Error {
  code = "login_failed";
  constructor(message: string) {
    super(message);
    this.name = "LoginError";
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const value = err as { code?: unknown; message?: unknown };
    if (typeof value.message === "string" && value.message) return value.message;
    if (typeof value.code === "string" && value.code) return value.code;
  }
  return String(err);
}

export function exitCodeFor(err: unknown): number {
  if (err instanceof ConfigError || err instanceof UsageError || err instanceof LoginError) return 2;
  if (err && typeof err === "object") {
    // The AliCloud SDK reports some failures with a numeric `code`, so guard
    // the type before calling string methods (a raw call throws a TypeError
    // that used to surface as a second, bogus error on stderr).
    const raw = (err as { code?: unknown }).code;
    if (typeof raw === "string") {
      if (/^(ECONN|ENOTFOUND|ETIMEDOUT)/.test(raw)) return 4;
      if (raw.startsWith("sls_")) return 3;
      return 3;
    }
    if (typeof raw === "number") return 3;
  }
  return 1;
}

export function errorCodeFor(err: unknown): ErrorCode {
  if (err instanceof ConfigError) return "CONFIG";
  if (err instanceof UsageError) return "USAGE";
  if (err instanceof LoginError) return "LOGIN";
  if (err && typeof err === "object") {
    const code = (err as { code?: string }).code;
    if (code) {
      if (/^(ECONN|ENOTFOUND|ETIMEDOUT)/.test(code)) return "CONNECTION";
      return "SLS";
    }
  }
  return "UNKNOWN";
}
