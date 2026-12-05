import { createHash } from "node:crypto";

export const HOUR = 3600000;
export const SIMULATOR_VERSION = "hourly-teaching-network-v1";
export const FEATURES = [
  "h",
  "target_hour_sin",
  "target_hour_cos",
  "target_weekday_sin",
  "target_weekday_cos",
  "weekend",
  "lag1",
  "lag24",
  "lag48",
  "lag168",
  "lag1_missing",
  "lag24_missing",
  "lag48_missing",
  "lag168_missing",
  "mean24",
  "std24",
  "min24",
  "max24",
  "count24",
  "mean168",
  "std168",
  "min168",
  "max168",
  "count168",
  "last",
  "last_age_hours",
  "partial24",
  "missing24",
];
export type Hour = {
  end: string;
  availableAt: string | null;
  quality: "complete" | "partial" | "missing";
  powerKw: number | null;
  confirmedIdle: boolean;
  observedSeconds: number;
};
const random = (hour: number, tag: string) =>
  createHash("sha256")
    .update(`${SIMULATOR_VERSION}:20261205:${hour}:${tag}`)
    .digest()
    .readUInt32LE(0) / 4294967296;
export const iso = (ms: number) => new Date(ms).toISOString();
// This independent virtual network never reads/writes live charging, Grid or money.
// A closed hour is observed before it can enter history. No future target is generated.
export function simulateHour(end: number): Hour {
  if (!Number.isFinite(end) || end % HOUR) throw new Error("UTC hour required");
  const start = new Date(end - HOUR),
    utc = start.getUTCHours();
  const idle = utc >= 1 && utc < 4; // explicit scheduled shutdown + full virtual meter coverage
  let watts = 0;
  for (let station = 0; station < 8; station++) {
    const weekend = [0, 6].includes(start.getUTCDay()) ? 0.74 : 1;
    const probability = Math.max(
      0.04,
      Math.min(
        0.96,
        (0.55 + 0.35 * Math.sin(((utc - 8 - (station % 3)) * Math.PI) / 12)) *
          weekend *
          (0.65 + station * 0.09),
      ),
    );
    let sessions = 0;
    for (let port = 0; port < 3 + (station % 4); port++)
      if (!idle && random(end, `${station}:port:${port}`) < probability)
        sessions++;
    const limit = station % 3 ? 22000 : 50000;
    watts += Math.min(
      Math.round(
        sessions * limit * (0.45 + 0.5 * random(end, `${station}:draw`)),
      ),
      65000 + 15000 * station,
    );
  }
  const q = random(end, "meter-quality");
  const quality = q < 0.01 ? "missing" : q < 0.03 ? "partial" : "complete";
  // Even during shutdown an outage stays missing/partial, never a fabricated zero.
  return {
    end: iso(end),
    availableAt: quality === "complete" ? iso(end) : null,
    quality,
    powerKw: quality === "complete" ? watts / 1000 : null,
    confirmedIdle: quality === "complete" && idle,
    observedSeconds:
      quality === "complete" ? 3600 : quality === "partial" ? 1800 : 0,
  };
}
export function simulateHistory(origin: number) {
  return Array.from({ length: 336 }, (_, i) =>
    simulateHour(origin - (335 - i) * HOUR),
  );
}
// No future rows, delayed rows, target loads, session outcomes or Grid plans enter X.
export function makeFeatures(
  rows: Hour[],
  origin: number,
  h: number,
): (number | null)[] {
  if (
    origin % HOUR ||
    !Number.isFinite(origin) ||
    !Number.isInteger(h) ||
    h < 1 ||
    h > 24
  )
    throw new Error("Invalid origin/horizon");
  const past = rows
    .filter((r) => Date.parse(r.end) <= origin)
    .sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
  const known = past.filter(
    (r) =>
      r.quality === "complete" &&
      r.powerKw !== null &&
      r.availableAt !== null &&
      Date.parse(r.availableAt) <= origin,
  );
  const index = new Map(known.map((r) => [Date.parse(r.end), r.powerKw!]));
  const target = new Date(origin + h * HOUR),
    weekday = (target.getUTCDay() + 6) % 7;
  const lags = [1, 24, 48, 168].map(
    (l) => index.get(origin - l * HOUR) ?? null,
  );
  const x: (number | null)[] = [
    h,
    Math.sin((target.getUTCHours() * Math.PI) / 12),
    Math.cos((target.getUTCHours() * Math.PI) / 12),
    Math.sin((weekday * Math.PI) / 3.5),
    Math.cos((weekday * Math.PI) / 3.5),
    Number(weekday >= 5),
    ...lags,
    ...lags.map((v) => Number(v === null)),
  ];
  for (const window of [24, 168]) {
    const values = known
      .filter((r) => Date.parse(r.end) > origin - window * HOUR)
      .map((r) => r.powerKw!);
    const mean = values.length
      ? values.reduce((a, b) => a + b, 0) / values.length
      : null;
    x.push(
      mean,
      mean === null
        ? null
        : Math.sqrt(
            values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length,
          ),
      values.length ? Math.min(...values) : null,
      values.length ? Math.max(...values) : null,
      values.length,
    );
  }
  const last = known.at(-1),
    recent = past.filter((r) => Date.parse(r.end) > origin - 24 * HOUR);
  x.push(
    last?.powerKw ?? null,
    last ? (origin - Date.parse(last.end)) / HOUR : null,
    recent.filter((r) => r.quality === "partial").length,
    recent.filter((r) => r.quality === "missing").length,
  );
  return x;
}
