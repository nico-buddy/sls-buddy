import type { OutputFormat } from "../config/config";

export interface LogRow {
  time: string | null;
  timestamp: number | null;
  contents: Record<string, unknown>;
}

export interface LogSummary {
  time: string | null;
  preview: string;
  keys: string[];
}

export interface QueryMeta {
  project: string;
  logstore: string;
  keyword: string;
  from: string;
  to: string;
  line: number;
  offset: number;
  reverse: boolean;
  count: number;
}

export interface CheckRow {
  check: string;
  status: "ok" | "warn" | "fail";
  detail: string;
}

export interface SuccessEnvelope {
  /** false only when a diagnostic command ran fine but found problems (doctor). */
  ok: boolean;
  command: string;
  profile: string;
  query?: QueryMeta;
  summary?: LogSummary[];
  logs?: LogRow[];
  logstores?: string[];
  healthy?: boolean;
  checks?: CheckRow[];
  truncated?: boolean;
  warnings?: string[];
  durationMs: number;
}

export interface ErrorEnvelope {
  ok: false;
  command: string;
  code: string;
  reason: string;
  durationMs: number;
}

export type ResolvedFormat = Exclude<OutputFormat, "auto">;

export function resolveFormat(requested: OutputFormat, stdoutIsTTY: boolean): ResolvedFormat {
  if (requested === "auto") return stdoutIsTTY ? "table" : "json";
  return requested;
}
