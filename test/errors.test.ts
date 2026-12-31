import { ConfigError, LoginError, UsageError, describeError, errorCodeFor, exitCodeFor } from "../src/errors";

describe("exitCodeFor", () => {
  it("returns 2 for config and usage errors", () => {
    expect(exitCodeFor(new ConfigError("bad config"))).toBe(2);
    expect(exitCodeFor(new UsageError("bad usage"))).toBe(2);
  });

  it("returns 4 for connection-level codes", () => {
    expect(exitCodeFor({ code: "ECONNRESET" })).toBe(4);
    expect(exitCodeFor({ code: "ENOTFOUND" })).toBe(4);
    expect(exitCodeFor({ code: "ETIMEDOUT" })).toBe(4);
  });

  it("returns 3 for sls_ prefixed codes and other SLS errors", () => {
    expect(exitCodeFor({ code: "sls_invalid" })).toBe(3);
    // The AliCloud SDK sets a numeric code on some responses; this used to
    // throw `code.startsWith is not a function` and print a stack trace.
    expect(() => exitCodeFor({ code: 400 })).not.toThrow();
    expect(exitCodeFor({ code: 400 })).toBe(3);
    expect(exitCodeFor({ code: null })).toBe(1);
  });

  it("returns 1 for unknown errors", () => {
    expect(exitCodeFor(new Error("boom"))).toBe(1);
    expect(exitCodeFor("bare string")).toBe(1);
  });

  it("reports login failures separately from unknown errors", () => {
    expect(exitCodeFor(new LoginError("login failed"))).toBe(2);
    expect(errorCodeFor(new LoginError("login failed"))).toBe("LOGIN");
  });
});

describe("errorCodeFor", () => {
  it("maps concrete error classes and shapes", () => {
    expect(errorCodeFor(new ConfigError("x"))).toBe("CONFIG");
    expect(errorCodeFor(new UsageError("x"))).toBe("USAGE");
    expect(errorCodeFor({ code: "ECONNRESET" })).toBe("CONNECTION");
    expect(errorCodeFor({ code: "sls_invalid" })).toBe("SLS");
    expect(errorCodeFor(new Error("boom"))).toBe("UNKNOWN");
  });

  it("matches exitCodeFor on non-string codes without throwing", () => {
    const err = { code: 400, message: "LogStoreNotExist" };
    expect(() => errorCodeFor(err)).not.toThrow();
    expect(errorCodeFor(err)).toBe("SLS");
    expect(exitCodeFor(err)).toBe(3);
  });
});

describe("describeError", () => {
  it("prefers message then code then string form", () => {
    expect(describeError(new Error("boom"))).toBe("boom");
    expect(describeError({ message: "from message", code: "CID" })).toBe("from message");
    expect(describeError({ code: "ONLY_CODE" })).toBe("ONLY_CODE");
    expect(describeError(42)).toBe("42");
  });
});
