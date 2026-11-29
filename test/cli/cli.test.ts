import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli } from "../../src/main";
import { VERSION } from "../../src/version";

function makeDeps(stdoutIsTTY = true) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  return {
    stdout,
    stderr,
    stdin: new PassThrough(),
    stdoutIsTTY,
    stdinIsTTY: false,
    env: {} as NodeJS.ProcessEnv,
    cwd: process.cwd(),
    // Never let tests pick up the developer's real user-level config.
    homeDir: path.join(os.tmpdir(), "slsb-test-home-does-not-exist"),
  };
}

function readStream(stream: PassThrough): string {
  const chunks: Buffer[] = [];
  let chunk: Buffer | null;
  while ((chunk = stream.read()) !== null) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

describe("runCli", () => {
  it("shows version with --version", async () => {
    const deps = makeDeps();
    const code = await runCli(["--version"], deps);
    expect(code).toBe(0);
    expect(readStream(deps.stdout)).toContain(`slsb ${VERSION}`);
  });

  it("shows help with --help", async () => {
    const deps = makeDeps();
    const code = await runCli(["--help"], deps);
    expect(code).toBe(0);
    const out = readStream(deps.stdout);
    expect(out).toContain("slsb");
    expect(out).toContain("Usage:");
    expect(out).toContain("Commands:");
  });

  it("shows help with no args", async () => {
    const deps = makeDeps();
    const code = await runCli([], deps);
    expect(code).toBe(0);
    expect(readStream(deps.stdout)).toContain("Usage:");
  });

  it("returns 2 for unknown command", async () => {
    const deps = makeDeps();
    const code = await runCli(["nope"], deps);
    expect(code).toBe(2);
    expect(readStream(deps.stderr)).toContain("Unknown command");
  });

  it("returns 2 for invalid --format", async () => {
    const deps = makeDeps();
    const code = await runCli(["query", "test", "--format", "xml"], deps);
    expect(code).toBe(2);
    expect(readStream(deps.stderr)).toContain("--format must be one of");
  });

  it("--from not valid for logstores", async () => {
    const deps = makeDeps();
    const code = await runCli(["logstores", "--from", "2026-01-01"], deps);
    expect(code).toBe(2);
    expect(readStream(deps.stderr)).toContain("--from is only valid for query");
  });

  it("browse mode uses the profile default query when none is given", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-cli-"));
    fs.writeFileSync(
      path.join(tmpDir, "slsb.config.json"),
      JSON.stringify({
        profiles: {
          p: {
            endpoint: "https://cn-shanghai.log.aliyuncs.com",
            project: "proj",
            accessKeyId: "AK",
            accessKeySecret: "SK",
            defaultLogstore: "ls",
          },
        },
      })
    );

    const queries: string[] = [];
    const deps = {
      ...makeDeps(),
      cwd: tmpDir,
      stdinIsTTY: true,
      slsFactory: () => ({
        getLogs: async (params: { query: string }) => {
          queries.push(params.query);
          return { body: [] };
        },
        listLogStores: async () => ({ body: { logstores: [] } }),
      }),
    };

    const code = await runCli(["query", "--profile", "p"], deps);
    expect(code).toBe(0);
    expect(queries).toEqual(["*"]);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("doctor", () => {
    function doctorDeps(tmpDir: string, listLogStores: () => Promise<unknown>) {
      fs.writeFileSync(
        path.join(tmpDir, "slsb.config.json"),
        JSON.stringify({
          profiles: {
            p: {
              endpoint: "https://cn-shanghai.log.aliyuncs.com",
              project: "proj",
              accessKeyId: "AK",
              accessKeySecret: "SK",
              defaultLogstore: "ls",
            },
          },
        })
      );

      return {
        ...makeDeps(false),
        cwd: tmpDir,
        env: { PATH: process.env.PATH } as NodeJS.ProcessEnv,
        slsFactory: () => ({
          getLogs: async () => ({ body: [] }),
          listLogStores,
        }),
      };
    }

    it("reports every check, not just a one-line verdict", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-doctor-"));
      const deps = doctorDeps(tmpDir, async () => ({ body: { logstores: ["a", "b"] } }));

      const code = await runCli(["doctor", "--profile", "p", "--format", "json"], deps);
      const out = JSON.parse(readStream(deps.stdout));

      expect(code).toBe(0);
      expect(out.healthy).toBe(true);
      expect(out.ok).toBe(true);
      // config/endpoint/project/default logstore/connection/output
      expect(Array.isArray(out.checks)).toBe(true);
      expect(out.checks.length).toBeGreaterThanOrEqual(5);
      expect(out.checks.find((c: { check: string }) => c.check === "connection").detail).toContain(
        "2 logstores visible"
      );

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("marks the run failed when a check fails", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-doctor-"));
      const deps = doctorDeps(tmpDir, async () => {
        throw new Error("signature not match");
      });

      const code = await runCli(["doctor", "--profile", "p", "--format", "json"], deps);
      const out = JSON.parse(readStream(deps.stdout));

      expect(code).toBe(1);
      expect(out.healthy).toBe(false);
      // ok/healthy/exit code must all agree: this used to report ok:true.
      expect(out.ok).toBe(false);
      expect(
        out.checks.find((c: { check: string }) => c.check === "connection").status
      ).toBe("fail");

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("records an unhealthy doctor run as not ok in the audit log", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-doctor-"));
      const auditPath = path.join(tmpDir, "calls.jsonl");
      const deps = doctorDeps(tmpDir, async () => {
        throw new Error("boom");
      });

      const code = await runCli(
        ["doctor", "--profile", "p", "--format", "json", "--audit-log", auditPath],
        deps
      );
      expect(code).toBe(1);

      const entry = JSON.parse(fs.readFileSync(auditPath, "utf8").trim());
      expect(entry.command).toBe("doctor");
      expect(entry.ok).toBe(false);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("renders a check table in table format", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "slsb-doctor-"));
      const deps = doctorDeps(tmpDir, async () => ({ body: { logstores: [] } }));

      const code = await runCli(["doctor", "--profile", "p", "--format", "table"], deps);
      const out = readStream(deps.stdout);

      expect(code).toBe(0);
      expect(out).toContain("CHECK");
      expect(out).toContain("STATUS");
      expect(out).toContain("endpoint");
      expect(out).toContain("All checks passed.");

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });
});
