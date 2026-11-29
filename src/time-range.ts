const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?$/;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatTs(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

interface ParsedTime {
  ts: number;
  label: string;
  dateOnly: boolean;
}

function parseOne(text: string | undefined, fallback: number): ParsedTime {
  if (text == null || String(text).trim() === "") {
    return { ts: fallback, label: formatTs(fallback), dateOnly: false };
  }
  const s = String(text).trim();

  if (/^\d+$/.test(s)) {
    const ts = parseInt(s, 10);
    return { ts, label: formatTs(ts), dateOnly: false };
  }

  const m = s.match(DATETIME_RE);
  if (!m) {
    throw new Error(
      `invalid time "${s}"; expect yyyy-MM-dd or yyyy-MM-dd HH:mm:ss or unix seconds`
    );
  }
  const [, y, mo, d, h = "0", mi = "0", sec = "0"] = m;
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(sec);
  if (month < 1 || month > 12) {
    throw new Error(`invalid month "${mo}" in time "${s}"; expect 01-12`);
  }
  if (day < 1 || day > 31) {
    throw new Error(`invalid day "${d}" in time "${s}"; expect 01-31`);
  }
  const year = Number(y);
  const daysInMonth = [
    31,
    (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
  ];
  if (day > daysInMonth[month - 1]) {
    throw new Error(`invalid day "${d}" for month "${mo}" in time "${s}"`);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`invalid time component in "${s}"; expect HH:MM:SS in 00-23:00-59:00-59`);
  }
  const dateOnly = m[4] === undefined;
  const dt = new Date(year, month - 1, day, hour, minute, second);
  const ts = Math.floor(dt.getTime() / 1000);
  return { ts, label: formatTs(ts), dateOnly };
}

export interface TimeRange {
  fromTs: number;
  toTs: number;
  fromLabel: string;
  toLabel: string;
}

export function resolveTimeRange(fromInput?: string, toInput?: string): TimeRange {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
  const startFallback = Math.floor(startOfToday.getTime() / 1000);
  const endFallback = Math.floor(endOfToday.getTime() / 1000);

  if (fromInput && !toInput) {
    const fromParsed = parseOne(fromInput, startFallback);
    if (fromParsed.dateOnly) {
      const d = new Date(fromParsed.ts * 1000);
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0);
      const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
      return {
        fromTs: Math.floor(dayStart.getTime() / 1000),
        toTs: Math.floor(dayEnd.getTime() / 1000),
        fromLabel: formatTs(Math.floor(dayStart.getTime() / 1000)),
        toLabel: formatTs(Math.floor(dayEnd.getTime() / 1000)),
      };
    }
  }

  const from = parseOne(fromInput, startFallback);
  const to = parseOne(toInput, endFallback);

  let toTs = to.ts;
  if (to.dateOnly) {
    const d = new Date(to.ts * 1000);
    toTs = Math.floor(
      new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59).getTime() / 1000
    );
  }

  if (from.ts >= toTs) {
    throw new Error("from_time must be earlier than to_time");
  }

  return {
    fromTs: from.ts,
    toTs,
    fromLabel: formatTs(from.ts),
    toLabel: formatTs(toTs),
  };
}
