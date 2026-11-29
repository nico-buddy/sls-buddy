import { resolveTimeRange, formatTs } from "../src/time-range";

describe("formatTs", () => {
  it("formats a unix timestamp as yyyy-MM-dd HH:mm:ss", () => {
    const ts = Math.floor(new Date(2026, 9, 15, 14, 30, 0).getTime() / 1000);
    expect(formatTs(ts)).toBe("2026-10-15 14:30:00");
  });
});

describe("resolveTimeRange", () => {
  const oct1Start = Math.floor(new Date(2026, 9, 1, 0, 0, 0).getTime() / 1000);
  const oct1End = Math.floor(new Date(2026, 9, 1, 23, 59, 59).getTime() / 1000);

  it("defaults to today 00:00:00 ~ 23:59:59 when no args", () => {
    const range = resolveTimeRange();
    const now = new Date();
    const startOfToday = Math.floor(
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0).getTime() / 1000
    );
    const endOfToday = Math.floor(
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59).getTime() / 1000
    );
    expect(range.fromTs).toBe(startOfToday);
    expect(range.toTs).toBe(endOfToday);
  });

  it("date-only from without to → whole that day", () => {
    const range = resolveTimeRange("2026-10-01");
    expect(range.fromTs).toBe(oct1Start);
    expect(range.toTs).toBe(oct1End);
  });

  it("date-only from and to → each expanded to full day", () => {
    const range = resolveTimeRange("2026-10-01", "2026-10-03");
    expect(range.fromTs).toBe(oct1Start);
    expect(range.toTs).toBe(
      Math.floor(new Date(2026, 9, 3, 23, 59, 59).getTime() / 1000)
    );
  });

  it("datetime from and to", () => {
    const range = resolveTimeRange("2026-10-01 09:00:00", "2026-10-01 10:00:00");
    expect(range.fromTs).toBe(
      Math.floor(new Date(2026, 9, 1, 9, 0, 0).getTime() / 1000)
    );
    expect(range.toTs).toBe(
      Math.floor(new Date(2026, 9, 1, 10, 0, 0).getTime() / 1000)
    );
  });

  it("unix seconds", () => {
    const range = resolveTimeRange("1735660800", "1735747200");
    expect(range.fromTs).toBe(1735660800);
    expect(range.toTs).toBe(1735747200);
  });

  it("throws on invalid format", () => {
    expect(() => resolveTimeRange("not-a-date")).toThrow("invalid time");
  });

  it("throws when from >= to", () => {
    expect(() => resolveTimeRange("2026-10-03", "2026-10-01")).toThrow("from_time must be earlier than to_time");
  });

  it("throws on invalid month", () => {
    expect(() => resolveTimeRange("2026-13-01")).toThrow("invalid month");
  });

  it("throws on invalid day for February", () => {
    expect(() => resolveTimeRange("2026-02-30")).toThrow("invalid day");
  });
});
