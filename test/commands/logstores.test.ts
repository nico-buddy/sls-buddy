import { runLogstoresCommand } from "../../src/commands/logstores";
import type { CommandContext } from "../../src/commands/types";
import type { ResolvedConfig } from "../../src/config/config";
import { createFakeSls } from "../helpers/fake-sls";

function makeConfig(): ResolvedConfig {
  return {
    profile: {
      name: "test",
      endpoint: "https://sls.log.aliyuncs.com",
      project: "test-project",
      accessKeyId: "AK",
      accessKeySecret: "SK",
      securityToken: null,
      defaultLogstore: null,
      defaultLine: 20,
      defaultQuery: "*",
    },
    output: { format: "auto", maxColWidth: 60 },
    audit: { enabled: false, path: null },
    configPath: null,
    auth: "ak",
  };
}

describe("runLogstoresCommand", () => {
  it("lists logstores as sorted array", async () => {
    const sls = createFakeSls({
      logstores: {
        body: {
          count: 3,
          total: 3,
          logstores: ["zebra", "alpha", "mid"],
        },
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runLogstoresCommand(ctx);
    expect(result.logstores).toEqual(["alpha", "mid", "zebra"]);
    expect(sls.listLogStoresCalls[0].projectName).toBe("test-project");
  });

  it("handles array body", async () => {
    const sls = createFakeSls({
      logstores: {
        body: ["store1", "store2"],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runLogstoresCommand(ctx);
    expect(result.logstores).toEqual(["store1", "store2"]);
  });

  it("handles object items with logstoreName", async () => {
    const sls = createFakeSls({
      logstores: {
        body: [
          { logstoreName: "store1" },
          { logstoreName: "store2" },
        ],
      },
    });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runLogstoresCommand(ctx);
    expect(result.logstores).toEqual(["store1", "store2"]);
  });

  it("returns empty array when body is missing", async () => {
    const sls = createFakeSls({ logstores: {} });
    const ctx: CommandContext = { config: makeConfig(), sls, logstore: null };

    const result = await runLogstoresCommand(ctx);
    expect(result.logstores).toEqual([]);
  });
});
