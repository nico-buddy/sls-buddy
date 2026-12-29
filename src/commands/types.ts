import type { ResolvedConfig } from "../config/config";
import type { SlsClient } from "../sls-client";

export interface CommandContext {
  config: ResolvedConfig;
  sls: SlsClient;
  logstore: string | null;
  sessionError?: unknown;
}

export interface CheckRow {
  check: string;
  status: "ok" | "warn" | "fail";
  detail: string;
}

export interface CommandResult {
  query?: import("../output/envelope").QueryMeta;
  summary?: import("../output/envelope").LogSummary[];
  logs?: import("../output/envelope").LogRow[];
  logstores?: string[];
  healthy?: boolean;
  checks?: CheckRow[];
  truncated?: boolean;
  warnings?: string[];
  exitCode?: number;
}
