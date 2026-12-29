import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, resolveConfigPath } from "../../src/config/config";
import { ConfigError } from "../../src/errors";

const validConfig = {
  defaultProfile: "crm-prod",
  profiles: {
    "crm-prod": {
      endpoint: "https://cn-shanghai.log.aliyuncs.com",
      project: "crm-prod",
      accessKeyId: "LTAI_TEST",
      accessKeySecretEnv: "SLSB_TEST_SECRET",
      defaultLogstore: "app-web",
      defaultLine: 20,
    },
    "crm-dev": {
      endpoint: "https://cn-shanghai.log.aliyuncs.com",
      project: "crm-dev",
      accessKeyId: "LTAI_DEV",
      accessKeySecret: "secret123",
      defaultLogstore: "crm-sugarcrm",
    },
  },
};

function writeTempConfig(dir: string, data: object): string {
  const filePath = path.join(dir, "slsb.config.json");
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return filePath;
}

function baseEnv(): NodeJS.ProcessEnv {
  return { SLSB_TEST_SECRET: "prod-secret" };
}

describe("loadConfig", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-test-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("loads a profile from config file with accessKeySecretEnv", () => {
    writeTempConfig(tmpDir, validConfig);
    const cfg = loadConfig(
      { profile: "crm-prod" },
      { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true }
    );
    expect(cfg.profile.name).toBe("crm-prod");
    expect(cfg.profile.endpoint).toBe("https://cn-shanghai.log.aliyuncs.com");
    expect(cfg.profile.project).toBe("crm-prod");
    expect(cfg.profile.accessKeyId).toBe("LTAI_TEST");
    expect(cfg.profile.accessKeySecret).toBe("prod-secret");
    expect(cfg.profile.defaultLogstore).toBe("app-web");
    expect(cfg.profile.defaultLine).toBe(20);
    expect(cfg.configPath).toBeTruthy();
  });

  it("loads a profile with inline accessKeySecret", () => {
    writeTempConfig(tmpDir, validConfig);
    const cfg = loadConfig(
      { profile: "crm-dev" },
      { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true }
    );
    expect(cfg.profile.accessKeySecret).toBe("secret123");
    expect(cfg.profile.defaultLine).toBe(20);
  });

  it("throws when profiles defined but no profile specified", () => {
    writeTempConfig(tmpDir, validConfig);
    expect(() =>
      loadConfig({}, { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true })
    ).toThrow("No profile specified");
  });

  it("keeps the no-profile error readable when many environments are configured", () => {
    const manyProfiles: Record<string, unknown> = {};
    for (const name of ["pro-web", "pro-erp"]) manyProfiles[name] = validConfig.profiles["crm-prod"];
    for (const env of ["sit", "sit2", "dev", "uat"]) {
      manyProfiles[`${env}-web`] = validConfig.profiles["crm-prod"];
      manyProfiles[`${env}-service`] = validConfig.profiles["crm-prod"];
    }
    writeTempConfig(tmpDir, { profiles: manyProfiles });

    let message = "";
    try {
      loadConfig({}, { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    // prod profiles stay inline; non-prod ones collapse into a count by env.
    expect(message).toContain("pro-web, pro-erp");
    expect(message).toContain("(+ 8 non-prod: sit/sit2/dev/uat)");
    expect(message).not.toContain("sit-web, sit-service");
  });

  it("throws on unknown profile", () => {
    writeTempConfig(tmpDir, validConfig);
    expect(() =>
      loadConfig({ profile: "nope" }, { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir })
    ).toThrow('Unknown profile "nope"');
  });

  it("loads a profile without access keys in web auth mode", () => {
    writeTempConfig(tmpDir, {
      profiles: {
        "crm-prod": {
          endpoint: "https://cn-shanghai.log.aliyuncs.com",
          project: "crm-prod",
          defaultLogstore: "app-web",
        },
      },
    });
    const cfg = loadConfig(
      { profile: "crm-prod" },
      {
        env: {},
        cwd: tmpDir,
        homeDir: tmpDir,
        requireExplicitProfile: true,
        requireAccessKey: false,
        auth: "web",
      }
    );
    expect(cfg.auth).toBe("web");
    expect(cfg.profile.project).toBe("crm-prod");
    expect(cfg.profile.accessKeyId).toBe("");
  });

  it("throws when accessKeySecretEnv references unset env var", () => {
    writeTempConfig(tmpDir, validConfig);
    expect(() =>
      loadConfig(
        { profile: "crm-prod" },
        { env: {}, cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true }
      )
    ).toThrow("SLSB_TEST_SECRET");
  });

  it("env vars override config file values", () => {
    writeTempConfig(tmpDir, validConfig);
    const env = {
      ...baseEnv(),
      SLSB_ENDPOINT: "https://override.log.aliyuncs.com",
      SLSB_PROJECT: "override-project",
    };
    const cfg = loadConfig(
      { profile: "crm-prod" },
      { env, cwd: tmpDir, homeDir: tmpDir, requireExplicitProfile: true }
    );
    expect(cfg.profile.endpoint).toBe("https://override.log.aliyuncs.com");
    expect(cfg.profile.project).toBe("override-project");
  });

  it("legacy SLS_* env vars work", () => {
    const env: NodeJS.ProcessEnv = {
      SLS_ENDPOINT: "https://cn-shanghai.log.aliyuncs.com",
      SLS_ACCESS_KEY_ID: "LTAI_LEGACY",
      SLS_ACCESS_KEY_SECRET: "legacy-secret",
      SLS_PROJECT: "legacy-project",
    };
    const cfg = loadConfig({}, { env, cwd: tmpDir, homeDir: tmpDir });
    expect(cfg.profile.name).toBe("default");
    expect(cfg.profile.accessKeyId).toBe("LTAI_LEGACY");
    expect(cfg.profile.project).toBe("legacy-project");
  });

  it("resolveConfigPath finds local slsb.config.json", () => {
    writeTempConfig(tmpDir, validConfig);
    const p = resolveConfigPath({ env: {}, cwd: tmpDir, homeDir: tmpDir });
    expect(p).toBeTruthy();
    expect(p).toContain("slsb.config.json");
  });

  it("resolveConfigPath throws on explicit missing file", () => {
    expect(() =>
      resolveConfigPath({ configPath: "nope.json", env: {}, cwd: tmpDir })
    ).toThrow("Config file not found");
  });

  it("resolves a relative audit path against the config file directory", () => {
    const configPath = path.join(tmpDir, "slsb.config.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        profiles: {
          a: {
            endpoint: "https://cn-shanghai.log.aliyuncs.com",
            project: "p",
            accessKeyId: "AK",
            accessKeySecret: "SK",
          },
        },
        audit: { enabled: true, path: "./logs/calls.jsonl" },
      })
    );

    const cfg = loadConfig(
      { configPath },
      { env: {}, cwd: tmpDir, homeDir: tmpDir }
    );

    expect(cfg.audit.enabled).toBe(true);
    expect(cfg.audit.path).toBe(path.join(tmpDir, "logs", "calls.jsonl"));
  });

  it("resolves an --audit-log override against the working directory", () => {
    writeTempConfig(tmpDir, validConfig);
    const cfg = loadConfig(
      { profile: "crm-dev", auditLog: "audit.jsonl" },
      { env: baseEnv(), cwd: tmpDir, homeDir: tmpDir }
    );

    expect(cfg.audit.path).toBe(path.join(tmpDir, "audit.jsonl"));
  });
});
