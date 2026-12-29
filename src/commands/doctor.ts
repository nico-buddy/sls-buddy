import { describeError } from "../errors";
import type { CheckRow, CommandContext, CommandResult } from "./types";

export async function runDoctorCommand(ctx: CommandContext): Promise<CommandResult> {
  const checks: CheckRow[] = [];
  let exitCode = 0;

  checks.push({
    check: "config",
    status: "ok",
    detail: ctx.config.configPath ?? "environment only",
  });

  const profile = ctx.config.profile;
  checks.push({
    check: "endpoint",
    status: "ok",
    detail: profile.endpoint,
  });
  checks.push({
    check: "project",
    status: "ok",
    detail: profile.project,
  });
  checks.push({
    check: "auth",
    status: "ok",
    detail: ctx.config.auth,
  });
  if (ctx.config.auth === "web") {
    if (ctx.sessionError) {
      checks.push({
        check: "session",
        status: "fail",
        detail: describeError(ctx.sessionError),
      });
      exitCode = 1;
    } else {
      checks.push({
        check: "session",
        status: "ok",
        detail: "web session loaded",
      });
    }
  }

  if (profile.defaultLogstore) {
    checks.push({
      check: "default logstore",
      status: "ok",
      detail: profile.defaultLogstore,
    });
  } else {
    checks.push({
      check: "default logstore",
      status: "warn",
      detail: "not configured; pass --logstore explicitly",
    });
  }

  try {
    if (ctx.config.auth === "web" && ctx.sessionError) {
      throw ctx.sessionError;
    }
    const data = await ctx.sls.listLogStores({
      projectName: profile.project,
    });
    const body = (data as { body?: unknown })?.body;
    const raw = Array.isArray(body) ? body : (body as { logstores?: unknown[] })?.logstores ?? [];
    const count = Array.isArray(raw) ? raw.length : 0;
    checks.push({
      check: "connection",
      status: "ok",
      detail: `connected, ${count} logstore${count === 1 ? "" : "s"} visible`,
    });
  } catch (err) {
    checks.push({
      check: "connection",
      status: "fail",
      detail: describeError(err),
    });
    exitCode = 1;
  }

  const output = ctx.config.output;
  checks.push({
    check: "output",
    status: "ok",
    detail: `format=${output.format}, maxColWidth=${output.maxColWidth}`,
  });

  return {
    healthy: exitCode === 0,
    exitCode,
    checks,
    warnings: checks
      .filter((c) => c.status !== "ok")
      .map((c) => `${c.check}: ${c.detail}`),
  };
}
