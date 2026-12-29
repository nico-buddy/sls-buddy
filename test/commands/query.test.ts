import { runQueryCommand } from "../../src/commands/query";
import { UsageError } from "../../src/errors";
import type { CommandContext } from "../../src/commands/types";
import type { ResolvedConfig } from "../../src/config/config";
import { createFakeSls } from "../helpers/fake-sls";

function makeConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    profile: {
      name: "test",
      endpoint: "https://sls.log.aliyuncs.com",
      project: "test-project",
      accessKeyId: "AK",
      accessKeySecret: "SK",
      securityToken: null,
      defaultLogstore: "test-logstore",
      defaultLine: 20,
      defaultQuery: "*",
    },
    output: { format: "auto", maxColWidth: 60 },
    audit: { enabled: false, path: null },
    configPath: null,
    auth: "ak",
    ...overrides,
  };
}

describe("runQueryCommand", () => {
  it("queries with defaults from config", async () => {
    const sls = createFakeSls({
      logs: {
        body: [
          {
            __time__: "1735660800",
            content: JSON.stringify({ level: "INFO", msg: "hello" }),
          },
          {
            __time__: "1735660900",
            content: JSON.stringify({ level: "ERROR", msg: "world" }),
          },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "", logstore: null });

    expect(result.query).toBeDefined();
    expect(result.query!.logstore).toBe("test-logstore");
    expect(result.query!.keyword).toBe("*");
    expect(result.query!.count).toBe(2);
    expect(result.logs).toHaveLength(2);
    expect(result.logs![0].time).toBe("2025-01-01 00:00:00");
    expect(result.logs![0].contents.level).toBe("INFO");
    expect(result.logs![1].contents.level).toBe("ERROR");
    expect(sls.getLogsCalls).toHaveLength(1);
    expect(sls.getLogsCalls[0].projectName).toBe("test-project");
    expect(sls.getLogsCalls[0].logStoreName).toBe("test-logstore");
  });

  it("uses explicit logstore and query", async () => {
    const sls = createFakeSls({ logs: { body: [] } });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    await runQueryCommand(ctx, {
      query: "healthCode 30005",
      logstore: "custom-logstore",
      from: "2026-10-01",
      to: "2026-10-15",
      line: 50,
    });

    expect(sls.getLogsCalls[0].logStoreName).toBe("custom-logstore");
    expect(sls.getLogsCalls[0].query).toBe("healthCode 30005");
    expect(sls.getLogsCalls[0].line).toBe(50);
  });

  it("throws when no logstore available", async () => {
    const sls = createFakeSls();
    const ctx: CommandContext = {
      config: makeConfig({
        profile: {
          ...makeConfig().profile,
          defaultLogstore: null,
        },
      }),
      sls,
      logstore: null,
    };

    await expect(
      runQueryCommand(ctx, { query: "test", logstore: null })
    ).rejects.toThrow("logstore is required");

    await expect(
      runQueryCommand(ctx, { query: "test", logstore: null })
    ).rejects.toBeInstanceOf(UsageError);
  });

  it("parses content that is not JSON", async () => {
    const sls = createFakeSls({
      logs: {
        body: [
          {
            __time__: "1735660800",
            content: "plain text message",
          },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    expect(result.logs![0].contents.content).toBe("plain text message");
  });

  it("summary previews content and lists keys", async () => {
    const sls = createFakeSls({
      logs: {
        body: [
          {
            __time__: "1735660800",
            content: JSON.stringify({ level: "INFO", msg: "hello", trace: "abc" }),
          },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    expect(result.summary).toHaveLength(1);
    expect(result.summary![0].preview).toContain("hello");
    expect(result.summary![0].keys).toContain("level");
    expect(result.summary![0].keys).toContain("trace");
  });

  it("caps oversized string fields", async () => {
    const sls = createFakeSls({
      logs: {
        body: [
          {
            __time__: "1735660800",
            content: JSON.stringify({ message: "x".repeat(10000) }),
          },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    const message = result.logs![0].contents.message as string;
    expect(message.length).toBeLessThan(5000);
    expect(message).toContain("truncated");
    expect(result.truncated).toBe(true);
    expect(result.warnings?.[0]).toContain("capped");
  });

  it("does not ship the parsed payload twice", async () => {
    const sls = createFakeSls({
      logs: {
        body: [
          {
            __time__: "1735660800",
            content: JSON.stringify({ level: "INFO", message: "hello" }),
          },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    const contents = result.logs![0].contents;
    expect(contents.level).toBe("INFO");
    expect(contents.message).toBe("hello");
    expect(contents.content).toBeUndefined();
  });

  it("keeps non-object JSON content intact", async () => {
    const sls = createFakeSls({
      logs: {
        body: [{ __time__: "1735660800", content: JSON.stringify([1, 2, 3]) }],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    expect(result.logs![0].contents.content).toEqual([1, 2, 3]);
  });

  it("falls back to the whole row when there is no message field", async () => {
    const sls = createFakeSls({
      logs: {
        body: [{ __time__: "1735660800", content: JSON.stringify({ level: "INFO" }) }],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    expect(result.summary![0].preview).toContain("level");
  });

  it("returns full fields with noTruncate", async () => {
    const big = "x".repeat(10000);
    const sls = createFakeSls({
      logs: {
        body: [{ __time__: "1735660800", content: JSON.stringify({ message: big }) }],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, {
      query: "test",
      logstore: "ls",
      noTruncate: true,
    });
    expect(result.logs![0].contents.message).toBe(big);
    expect(result.truncated).toBe(false);
    expect(result.warnings).toBeUndefined();
  });

  it("stops adding rows once the total output budget is spent", async () => {
    const fields = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`f${i}`, "y".repeat(4000)])
    );
    const body = Array.from({ length: 100 }, () => ({
      __time__: "1735660800",
      content: JSON.stringify(fields),
    }));
    const sls = createFakeSls({ logs: { body } });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runQueryCommand(ctx, { query: "test", logstore: "ls" });
    expect(result.truncated).toBe(true);
    expect(result.logs!.length).toBeLessThan(100);
    expect(result.query!.count).toBe(result.logs!.length);
    expect(result.warnings?.[0]).toContain("truncated");
  });
});
