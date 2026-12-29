import { readConfiguredAuth, type ConfigPathOptions } from "../config/config";
import { UsageError } from "../errors";

export type AuthMode = "ak" | "web";

export function resolveAuthMode(
  explicit: string | undefined,
  options: ConfigPathOptions = {}
): AuthMode {
  const raw = (explicit ?? "").trim().toLowerCase();
  if (raw) {
    const mode = normalizeAuthMode(raw);
    if (mode) return mode;
    throw new UsageError('--auth must be "ak" or "web"');
  }
  return readConfiguredAuth(options) ?? "ak";
}

export function normalizeAuthMode(raw: string): AuthMode | null {
  if (raw === "ak") return "ak";
  if (raw === "web" || raw === "console") return "web";
  return null;
}
