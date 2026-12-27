import { createHash } from "node:crypto";

export const CPI_ROW_CANONICALIZATION_VERSION = "klamingo.cpi-row.v1" as const;

export interface CpiRowHashInput {
  series_id: string;
  observation_start: string;
  observation_end: string;
  unit: string;
  value_numeric: string;
  published_monthly_change: string | null;
  published_monthly_change_unit: string | null;
  release_id: string | null;
  release_stage: string | null;
  published_at: string | null;
  timestamp_basis: string;
  timestamp_precision: string;
  original_release_verified: boolean;
  canonicalization_version?: string;
}

export interface CpiRowCanonicalProjection {
  canonicalization_version: string;
  observation_end: string;
  observation_start: string;
  original_release_verified: boolean;
  published_at: string | null;
  published_monthly_change: string | null;
  published_monthly_change_unit: string | null;
  release_id: string | null;
  release_stage: string | null;
  series_id: string;
  timestamp_basis: string;
  timestamp_precision: string;
  unit: string;
  value_numeric: string;
}

const EXACT_DECIMAL_RE = /^-?[0-9]+(?:\.[0-9]+)?$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|z|([+-])(\d{2}):(\d{2}))$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

function assertValidCalendarDate(year: number, month: number, day: number, raw: string): void {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new Error(`Invalid calendar date: ${JSON.stringify(raw)}`);
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${JSON.stringify(raw)}`);
  }
}

export function canonicalizeDecimalString(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`Exact decimal string required, got ${typeof value}.`);
  }
  if (!EXACT_DECIMAL_RE.test(value)) {
    throw new Error(
      `Invalid exact decimal string ${JSON.stringify(value)}; must match ^-?[0-9]+(?:\\.[0-9]+)?$.`,
    );
  }
  const neg = value.startsWith("-");
  const unsigned = neg ? value.slice(1) : value;
  const dotIdx = unsigned.indexOf(".");
  const intPart = dotIdx === -1 ? unsigned : unsigned.slice(0, dotIdx);
  const fracPart = dotIdx === -1 ? "" : unsigned.slice(dotIdx + 1);

  const normInt = intPart.replace(/^0+/, "") || "0";
  const normFrac = fracPart.replace(/0+$/, "");
  if (normInt === "0" && normFrac.length === 0) {
    return "0";
  }
  const sign = neg ? "-" : "";
  return normFrac.length > 0 ? `${sign}${normInt}.${normFrac}` : `${sign}${normInt}`;
}

export function canonicalizeUtcTimestamp(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`ISO-8601 timestamp string or null required, got ${typeof value}.`);
  }
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) {
    throw new Error(
      `Invalid offset-aware ISO-8601 timestamp ${JSON.stringify(value)}; explicit offset or Z required.`,
    );
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7] ?? "";
  const tzToken = match[8];
  const tzSign = match[9];
  const tzHour = match[10] ? Number(match[10]) : 0;
  const tzMin = match[11] ? Number(match[11]) : 0;

  assertValidCalendarDate(year, month, day, value);
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Invalid time-of-day in timestamp: ${JSON.stringify(value)}`);
  }
  if (frac.length > 6) {
    throw new Error(
      `Timestamp precision exceeds microseconds (${frac.length} digits): ${JSON.stringify(value)}`,
    );
  }
  if (tzHour > 23 || tzMin > 59) {
    throw new Error(`Invalid UTC offset in timestamp: ${JSON.stringify(value)}`);
  }

  let offsetMs = 0;
  if (tzToken !== "Z" && tzToken !== "z") {
    const signFactor = tzSign === "-" ? -1 : 1;
    offsetMs = signFactor * (tzHour * 60 + tzMin) * 60 * 1000;
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
  const dt = new Date(utcMs);
  const microStr = frac.padEnd(6, "0");

  return (
    `${pad4(dt.getUTCFullYear())}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}` +
    `T${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}.${microStr}Z`
  );
}

function canonicalizeIsoDate(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`YYYY-MM-DD date string required, got ${typeof value}.`);
  }
  const match = ISO_DATE_RE.exec(value);
  if (!match) {
    throw new Error(`Invalid ISO date ${JSON.stringify(value)}; expected YYYY-MM-DD.`);
  }
  assertValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]), value);
  return value;
}

export function canonicalCpiRowProjection(input: CpiRowHashInput): CpiRowCanonicalProjection {
  const version = input.canonicalization_version ?? CPI_ROW_CANONICALIZATION_VERSION;
  if (version !== CPI_ROW_CANONICALIZATION_VERSION) {
    throw new Error(`Unsupported canonicalization_version: ${JSON.stringify(version)}.`);
  }
  if (typeof input.original_release_verified !== "boolean") {
    throw new TypeError("original_release_verified must be a boolean.");
  }

  const normVal = canonicalizeDecimalString(input.value_numeric);
  const normMom =
    input.published_monthly_change === null
      ? null
      : canonicalizeDecimalString(input.published_monthly_change);
  const normMomUnit =
    input.published_monthly_change === null ? null : input.published_monthly_change_unit;

  return {
    canonicalization_version: version,
    observation_end: canonicalizeIsoDate(input.observation_end),
    observation_start: canonicalizeIsoDate(input.observation_start),
    original_release_verified: input.original_release_verified,
    published_at: canonicalizeUtcTimestamp(input.published_at),
    published_monthly_change: normMom,
    published_monthly_change_unit: normMomUnit,
    release_id: input.release_id,
    release_stage: input.release_stage,
    series_id: input.series_id,
    timestamp_basis: input.timestamp_basis,
    timestamp_precision: input.timestamp_precision,
    unit: input.unit,
    value_numeric: normVal,
  };
}

export function canonicalCpiRowJson(input: CpiRowHashInput): string {
  const projection = canonicalCpiRowProjection(input);
  const sortedEntries = Object.keys(projection)
    .sort()
    .map((key) => [key, projection[key as keyof CpiRowCanonicalProjection]] as const);
  const ordered: Record<string, string | boolean | null> = {};
  for (const [key, val] of sortedEntries) {
    ordered[key] = val;
  }
  return JSON.stringify(ordered);
}

export function canonicalCpiRowSha256(input: CpiRowHashInput): {
  canonicalJson: string;
  sha256: string;
} {
  const canonicalJson = canonicalCpiRowJson(input);
  const sha256 = createHash("sha256").update(canonicalJson, "utf8").digest("hex");
  return { canonicalJson, sha256 };
}
