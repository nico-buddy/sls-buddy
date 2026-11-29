import { UsageError } from "../errors";
import { resolveTimeRange, formatTs } from "../time-range";
import type { LogRow, LogSummary, QueryMeta } from "../output/envelope";
import type { CommandContext, CommandResult } from "./types";

export interface QueryOptions {
  query: string;
  logstore: string | null;
  from?: string;
  to?: string;
  line?: number;
  offset?: number;
  reverse?: boolean;
  topic?: string;
  noTruncate?: boolean;
}

const PREVIEW_LIMIT = 800;
const SUMMARY_LIMIT = 5;

// Output caps. SLS rows can hold multi-KB messages, and agents pay for every
// byte: keep each string field bounded and stop adding rows once the payload
// would exceed the total budget.
const MAX_FIELD_CHARS = 4000;
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_DEPTH = 6;

export async function runQueryCommand(
  ctx: CommandContext,
  options: QueryOptions
): Promise<CommandResult> {
  const profile = ctx.config.profile;
  const logstore = options.logstore ?? profile.defaultLogstore;
  if (!logstore) {
    throw new UsageError(
      "logstore is required: pass --logstore, set defaultLogstore in the profile, or use SLSB_DEFAULT_LOGSTORE."
    );
  }

  const query = options.query || profile.defaultQuery;
  const line = options.line ?? profile.defaultLine;
  if (line < 1 || line > 100) {
    throw new UsageError("--line must be between 1 and 100");
  }
  const offset = options.offset ?? 0;
  const reverse = options.reverse ?? true;

  const range = resolveTimeRange(options.from, options.to);

  const data = await ctx.sls.getLogs({
    projectName: profile.project,
    logStoreName: logstore,
    from: range.fromTs,
    to: range.toTs,
    topic: options.topic || "",
    query,
    line,
    offset,
    reverse,
  });

  const mapped = mapLogs(data);
  const { rows, truncated, fieldsTruncated } = options.noTruncate
    ? { rows: mapped, truncated: false, fieldsTruncated: false }
    : capOutput(mapped);
  const queryMeta: QueryMeta = {
    project: profile.project,
    logstore,
    keyword: query,
    from: range.fromLabel,
    to: range.toLabel,
    line,
    offset,
    reverse,
    count: rows.length,
  };

  const budgetKb = Math.round(MAX_TOTAL_BYTES / 1024);
  const warnings: string[] = [];
  if (truncated) {
    warnings.push(
      `output truncated at ${budgetKb}KB; narrow --from/--to or reduce --line`
    );
  }
  if (fieldsTruncated) {
    warnings.push(
      `some fields exceeded ${MAX_FIELD_CHARS} chars and were capped; the marker keeps the original length`
    );
  }

  return {
    query: queryMeta,
    summary: summarize(rows),
    logs: rows,
    truncated: truncated || fieldsTruncated,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

interface CapStats {
  fieldsTruncated: boolean;
}

/** Bound per-field size, then stop adding rows once the total budget is spent. */
function capOutput(
  rows: LogRow[]
): { rows: LogRow[]; truncated: boolean; fieldsTruncated: boolean } {
  const capped: LogRow[] = [];
  const stats: CapStats = { fieldsTruncated: false };
  let totalBytes = 0;
  let truncated = false;

  for (const row of rows) {
    const bounded: LogRow = {
      ...row,
      contents: capValue(row.contents, MAX_FIELD_CHARS, 0, stats) as Record<string, unknown>,
    };
    const size = Buffer.byteLength(JSON.stringify(bounded), "utf8");
    if (capped.length > 0 && totalBytes + size > MAX_TOTAL_BYTES) {
      truncated = true;
      break;
    }
    totalBytes += size;
    capped.push(bounded);
  }

  return { rows: capped, truncated, fieldsTruncated: stats.fieldsTruncated };
}

function capValue(
  value: unknown,
  maxChars: number,
  depth: number,
  stats: CapStats
): unknown {
  if (typeof value === "string") {
    if (value.length <= maxChars) return value;
    stats.fieldsTruncated = true;
    return `${value.slice(0, maxChars)}…(truncated, ${value.length} chars)`;
  }
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `[array:${value.length}]`;
    return value.map((item) => capValue(item, maxChars, depth + 1, stats));
  }
  if (value !== null && typeof value === "object") {
    if (depth >= MAX_DEPTH) return "[object]";
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = capValue(inner, maxChars, depth + 1, stats);
    }
    return out;
  }
  return value;
}

function mapLogs(data: unknown): LogRow[] {
  const body = (data as { body?: unknown })?.body;
  if (!body || typeof body !== "object") return [];
  const items = Array.isArray(body) ? body : Object.values(body as Record<string, unknown>);
  return items.map((item) => {
    const src = (item ?? {}) as Record<string, unknown>;
    const contents: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (k === "__time__") continue;
      if (k === "content" && typeof v === "string") {
        try {
          const parsed = JSON.parse(v);
          if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
            // Flattening already copied every key; keeping the nested object
            // would ship the same payload twice.
            Object.assign(contents, parsed);
          } else {
            contents.content = parsed;
          }
        } catch {
          contents.content = v;
        }
      } else {
        contents[k] = v;
      }
    }
    const rawTime = src.__time__ ?? contents.__time__;
    let ts: number | null = null;
    if (rawTime != null) {
      const n = Number(rawTime);
      ts = Number.isFinite(n) ? Math.trunc(n) : null;
    }
    return {
      time: ts != null ? formatTs(ts) : null,
      timestamp: ts,
      contents,
    };
  });
}

function summarize(rows: LogRow[]): LogSummary[] {
  return rows.slice(0, SUMMARY_LIMIT).map((row) => {
    const c = row.contents || {};
    const content = c.content ?? c.message ?? c;
    let preview = typeof content === "string" ? content : JSON.stringify(content);
    if (preview.length > PREVIEW_LIMIT) preview = `${preview.slice(0, PREVIEW_LIMIT)}...(truncated)`;
    return {
      time: row.time,
      preview,
      keys: Object.keys(c).sort().slice(0, 20),
    };
  });
}
