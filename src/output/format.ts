import stringWidth from "string-width";
import type { ResolvedFormat, SuccessEnvelope } from "./envelope";

export interface RenderOptions {
  maxColWidth: number;
}

export function renderSuccess(
  envelope: SuccessEnvelope,
  format: ResolvedFormat,
  options: RenderOptions
): string {
  switch (format) {
    case "json":
      return JSON.stringify(envelope, null, 2);
    case "table":
      return renderTable(envelope, options);
  }
}

function renderTable(envelope: SuccessEnvelope, options: RenderOptions): string {
  if (envelope.logstores) {
    return renderLogstores(envelope);
  }

  if (envelope.logs) {
    return renderLogs(envelope, options);
  }

  if (envelope.healthy !== undefined) {
    return renderDoctor(envelope);
  }

  return JSON.stringify(envelope, null, 2);
}

function renderLogstores(envelope: SuccessEnvelope): string {
  const logstores = envelope.logstores!;
  if (logstores.length === 0) return "(no logstores)";

  const colWidth = Math.max("LOGSTORE".length, ...logstores.map((s) => displayWidth(s)));
  const lines: string[] = [
    formatRow(["LOGSTORE"], [colWidth]),
    formatRow(["-".repeat(colWidth)], [colWidth]),
    ...logstores.map((name) => formatRow([name], [colWidth])),
  ];
  return lines.join("\n");
}

function renderLogs(envelope: SuccessEnvelope, options: RenderOptions): string {
  const logs = envelope.logs!;
  const query = envelope.query;
  if (!query) return "(no query metadata)";

  const headers = ["#", "TIME", "PREVIEW"];
  const body = logs.map((log, i) => [
    String(i + 1),
    log.time ?? "-",
    truncate(logPreview(log), options.maxColWidth),
  ]);

  const widths = headers.map((header, index) => {
    const contentWidth = Math.max(
      displayWidth(header),
      ...body.map((row) => displayWidth(row[index]))
    );
    return Math.max(1, Math.min(contentWidth, options.maxColWidth));
  });

  const lines: string[] = [];
  lines.push(formatRow(headers, widths));
  lines.push(widths.map((w) => "-".repeat(w)).join("  "));

  if (body.length === 0) {
    lines.push("(no logs)");
    return lines.join("\n");
  }

  for (const row of body) {
    lines.push(formatRow(row, widths));
  }

  lines.push("");
  lines.push(`project: ${query.project}  logstore: ${query.logstore}  keyword: ${query.keyword}`);
  lines.push(`from: ${query.from}  to: ${query.to}  line: ${query.line}  offset: ${query.offset}  count: ${query.count}`);

  return lines.join("\n");
}

function renderDoctor(envelope: SuccessEnvelope): string {
  const checks = envelope.checks ?? [];
  const lines: string[] = [];

  if (checks.length > 0) {
    const headers = ["CHECK", "STATUS", "DETAIL"];
    const rows = checks.map((c) => [c.check, c.status, c.detail]);
    const widths = headers.map((header, index) =>
      Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[index])))
    );
    lines.push(formatRow(headers, widths));
    lines.push(formatRow(widths.map((w) => "-".repeat(w)), widths));
    for (const row of rows) lines.push(formatRow(row, widths));
    lines.push("");
  }

  lines.push(envelope.healthy ? "All checks passed." : "Some checks failed.");
  return lines.join("\n");
}

function logPreview(log: { contents: Record<string, unknown> }): string {
  const c = log.contents || {};
  const content = c.content ?? c.message;
  if (typeof content === "string") return content;
  if (content !== undefined) return JSON.stringify(content);
  return JSON.stringify(c);
}

function truncate(text: string, maxWidth: number): string {
  if (displayWidth(text) <= maxWidth) return text;
  const target = Math.max(0, maxWidth - 1);
  const chars = Array.from(text);
  let result = "";
  let used = 0;
  for (const ch of chars) {
    const w = displayWidth(ch);
    if (used + w > target) break;
    result += ch;
    used += w;
  }
  return `${result}…`;
}

function formatRow(cells: string[], widths: number[]): string {
  return cells
    .map((cell, i) => {
      const padding = Math.max(0, widths[i] - displayWidth(cell));
      return cell + " ".repeat(padding);
    })
    .join("  ")
    .replace(/\s+$/, "");
}

function displayWidth(text: string): number {
  return stringWidth(text);
}
