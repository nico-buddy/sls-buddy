import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface AuditEntry {
  ts: string;
  profile: string;
  logstore: string | null;
  command: string;
  query?: string;
  ok: boolean;
  code?: string;
  rowCount?: number;
  durationMs: number;
}

/** Append one JSONL record. Auditing must never break a completed command. */
export async function writeAuditLog(
  logPath: string,
  entry: AuditEntry
): Promise<string | null> {
  try {
    await mkdir(path.dirname(logPath), { recursive: true });
    await appendFile(logPath, `${JSON.stringify(entry)}\n`, "utf8");
    return null;
  } catch (err) {
    return `Failed to write audit log ${logPath}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
