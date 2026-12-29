import crypto from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function extractMfaSecret(input: unknown): string {
  const raw = String(input || "").trim();
  if (!raw) return "";
  if (/^otpauth:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("MFA otpauth 链接无法解析");
    }
    const secret = url.searchParams.get("secret");
    if (!secret) throw new Error("otpauth 链接里没有 secret 参数");
    return secret.trim();
  }
  return raw;
}

export function decodeBase32(input: unknown): Buffer {
  const cleaned = extractMfaSecret(input)
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/[\s-]/g, "");
  if (!cleaned) throw new Error("MFA secret is empty");
  let bits = "";
  for (const ch of cleaned) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("MFA secret is not valid Base32");
    bits += idx.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function totp(
  secret: unknown,
  nowMs = Date.now(),
  stepSec = 30,
  digits = 6
): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(nowMs / 1000 / stepSec);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}
