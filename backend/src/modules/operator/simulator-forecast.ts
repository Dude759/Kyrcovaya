import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { transaction, type Database } from "../../db/pool.js";
import { HttpError } from "../../middleware/errors.js";
import { operatorOnly } from "../auth/middleware.js";
import { FOREST_HASH } from "./forest-trust.js";
import { predictForest, type Forest } from "./forest-runtime.js";
import {
  FEATURES,
  HOUR,
  SIMULATOR_VERSION,
  iso,
  makeFeatures,
  simulateHistory,
  type Hour,
} from "./simulator-history.js";
import { TRUSTED_MODEL_VERSION } from "./forecast-trust.js";

export async function readForest(): Promise<Forest> {
  return verifyForest(await readFile("assets/forest-v1.json", "utf8"));
}
export function verifyForest(text: string): Forest {
  const raw = text.replaceAll("\r\n", "\n").trim();
  if (createHash("sha256").update(raw).digest("hex") !== FOREST_HASH)
    throw new Error("Untrusted forest");
  const model = JSON.parse(raw) as Forest;
  if (
    model.format !== "sklearn-rf-regression-v1" ||
    model.modelVersion !== TRUSTED_MODEL_VERSION ||
    JSON.stringify(model.features) !== JSON.stringify(FEATURES) ||
    model.inputDtype !== "float32"
  )
    throw new Error("Incompatible forest");
  return model;
}
const checksum = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function calculateSimulatorForecast(
  model: Forest,
  rows: Hour[],
  origin: number,
) {
  // Filter BEFORE hashing, readiness, feature building and baseline selection.
  const past = rows
    .filter((r) => Date.parse(r.end) <= origin)
    .sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
  const known = past.filter(
    (r) =>
      r.quality === "complete" &&
      r.availableAt !== null &&
      Date.parse(r.availableAt) <= origin,
  );
  const recent = (hours: number) =>
    known.filter((r) => Date.parse(r.end) > origin - hours * HOUR);
  if (
    recent(24).length < 20 ||
    recent(168).length < 140 ||
    !known.length ||
    origin - Date.parse(known.at(-1)!.end) > 2 * HOUR
  )
    throw new HttpError(
      422,
      "NEEDS_MORE_DATA: недостаточно подтверждённых часов учебного сценария.",
    );
  const x = Array.from({ length: 24 }, (_, i) =>
    makeFeatures(past, origin, i + 1),
  );
  const predicted = predictForest(model, x);
  const index = new Map(known.map((r) => [Date.parse(r.end), r.powerKw]));
  const inputHash = checksum({
    scenario: SIMULATOR_VERSION,
    origin: iso(origin),
    rows: past,
  });
  return {
    source: "simulator" as const,
    mode: "dynamic_inference" as const,
    quality: "simulator_experiment_only",
    origin: iso(origin),
    modelVersion: model.modelVersion,
    scenarioVersion: SIMULATOR_VERSION,
    modelHash: FOREST_HASH,
    inputHash,
    history: {
      firstEnd: past[0].end,
      lastEnd: past.at(-1)!.end,
      hours: past.length,
      complete: known.length,
      partial: past.filter((r) => r.quality === "partial").length,
      missing: past.filter((r) => r.quality === "missing").length,
      confirmedIdleHours: known.filter((r) => r.confirmedIdle).length,
    },
    points: predicted.map((powerKw, i) => ({
      h: i + 1,
      time: iso(origin + (i + 1) * HOUR),
      powerKw,
      lastKw: known.at(-1)!.powerKw,
      weeklyKw: index.get(origin + (i + 1 - 168) * HOUR) ?? null,
    })),
  };
}
export async function runSimulatorForecast(
  pool: Database,
  organizationId: string,
  requestedOrigin?: string,
) {
  const model = await readForest().catch(() => {
    throw new HttpError(
      503,
      "Проверенная модель динамического прогноза недоступна.",
    );
  });
  return transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `ml-simulator:${organizationId}`,
    ]);
    const clock = (
      await db.query(
        "SELECT clock_timestamp() AS now,date_trunc('hour',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS origin",
      )
    ).rows[0];
    const current = (clock.origin as Date).getTime(),
      origin = requestedOrigin ? Date.parse(requestedOrigin) : current;
    if (
      !Number.isFinite(origin) ||
      origin % HOUR ||
      origin > current ||
      origin < current - 24 * HOUR
    )
      throw new HttpError(
        400,
        "Origin должен быть закрытой границей UTC часа за последние 24 часа.",
      );
    const generated = simulateHistory(origin);
    await db.query(
      `INSERT INTO ml_simulator_hours(organization_id,scenario_version,interval_end,available_at,quality,power_kw,confirmed_idle,observed_seconds)
      SELECT $1,$2,x."end"::timestamptz,x."availableAt"::timestamptz,x.quality,x."powerKw",x."confirmedIdle",x."observedSeconds"
      FROM jsonb_to_recordset($3::jsonb) AS x("end" text,"availableAt" text,quality text,"powerKw" float8,"confirmedIdle" boolean,"observedSeconds" integer)
      ON CONFLICT DO NOTHING`,
      [organizationId, SIMULATOR_VERSION, JSON.stringify(generated)],
    );
    const persisted = (
      await db.query(
        `SELECT interval_end,available_at,quality,power_kw,confirmed_idle,observed_seconds FROM ml_simulator_hours
      WHERE organization_id=$1 AND scenario_version=$2 AND interval_end BETWEEN $3::timestamptz-interval '335 hours' AND $3 ORDER BY interval_end`,
        [organizationId, SIMULATOR_VERSION, iso(origin)],
      )
    ).rows.map(
      (r) =>
        ({
          end: r.interval_end.toISOString(),
          availableAt: r.available_at?.toISOString() ?? null,
          quality: r.quality,
          powerKw: r.power_kw,
          confirmedIdle: r.confirmed_idle,
          observedSeconds: r.observed_seconds,
        }) as Hour,
    );
    if (checksum(persisted) !== checksum(generated))
      throw new HttpError(
        503,
        "История имитатора не прошла проверку воспроизводимости.",
      );
    const result = {
      ...calculateSimulatorForecast(model, persisted, origin),
      generatedAt: clock.now.toISOString(),
    };
    const run = (
      await db.query(
        `INSERT INTO simulator_forecast_runs(organization_id,origin,generated_at,model_version,scenario_version,input_hash,model_hash,result)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          organizationId,
          result.origin,
          result.generatedAt,
          result.modelVersion,
          SIMULATOR_VERSION,
          result.inputHash,
          FOREST_HASH,
          JSON.stringify(result),
        ],
      )
    ).rows[0];
    return { status: "ready" as const, runId: run.id, forecast: result };
  });
}
export function simulatorForecastRoutes(pool: Database) {
  const router = Router();
  router.use(operatorOnly);
  router.get("/forecast/simulator", async (req, res) => {
    z.object({}).strict().parse(req.query);
    const r = (
      await pool.query(
        "SELECT id,result FROM simulator_forecast_runs WHERE organization_id=$1 ORDER BY generated_at DESC,id DESC LIMIT 1",
        [req.identity!.organizationId],
      )
    ).rows[0];
    res.json(
      r
        ? { status: "ready", runId: r.id, forecast: r.result }
        : { status: "not_calculated", forecast: null },
    );
  });
  router.post(
    "/forecast/simulator",
    rateLimit({
      windowMs: 60000,
      limit: 12,
      keyGenerator: (req) => req.identity!.id,
      message: { message: "Слишком много расчётов. Повторите через минуту." },
    }),
    async (req, res) => {
      z.object({}).strict().parse(req.query);
      const input = z
        .object({ origin: z.iso.datetime().optional() })
        .strict()
        .parse(req.body ?? {});
      res.json(
        await runSimulatorForecast(
          pool,
          req.identity!.organizationId!,
          input.origin,
        ),
      );
    },
  );
  return router;
}
