import { extractMfaSecret, totp } from "../../src/auth/totp";

describe("totp", () => {
  it("matches the RFC 6238 SHA1 6-digit vector at t=59", () => {
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe("287082");
  });

  it("extracts the secret from an otpauth url", () => {
    const uri =
      "otpauth://totp/Aliyun:user@domain?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Aliyun";
    expect(extractMfaSecret(uri)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totp(uri, 59_000)).toBe("287082");
  });
});
