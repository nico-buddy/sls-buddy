import type { CommandContext, CommandResult } from "./types";

export async function runLogstoresCommand(ctx: CommandContext): Promise<CommandResult> {
  const profile = ctx.config.profile;
  const data = await ctx.sls.listLogStores({
    projectName: profile.project,
  });

  const body = (data as { body?: unknown })?.body;
  if (!body) {
    return { logstores: [] };
  }
  const raw = Array.isArray(body) ? body : (body as { logstores?: unknown }).logstores ?? [];
  const logstores = (Array.isArray(raw) ? raw : [])
    .map((item: unknown) =>
      typeof item === "string" ? item :
      (item as { logstoreName?: string })?.logstoreName ??
      (item as { logstore?: string })?.logstore ??
      (item as { name?: string })?.name
    )
    .filter((v: unknown): v is string => typeof v === "string")
    .sort();

  return { logstores };
}
