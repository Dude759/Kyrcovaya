import { after, before, test } from "node:test";
import "../src/config/env.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { type Server } from "node:http";
import { loadConfig } from "../src/config/env.js";
import { createPool, type Database } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { seed, demoOrganizationId } from "../seeds/seed.js";
import { createApp } from "../src/app.js";
import { hashPassword, hashToken } from "../src/modules/auth/security.js";

// Deliberately no in-memory SQL substitute and no fallback to DATABASE_URL.
const connection = process.env.TEST_DATABASE_URL;
if (!connection || !new URL(connection).pathname.endsWith("_test"))
  throw new Error(
    "TEST_DATABASE_URL must name a separate database ending in _test",
  );
const schema = `test_${randomBytes(10).toString("hex")}`;
const admin = createPool(connection);
let pool: Database;
let server: Server;
let base: string;
let driver: { token: string; user: { id: string } };
let operator: { token: string; user: { id: string } };
const demoPassword = "Integration12345";

async function request(
  path: string,
  method = "GET",
  body?: unknown,
  token?: string,
  origin?: string,
) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // Heterogeneous HTTP responses are asserted below at runtime; pg is real in every case.
  const data: any = response.status === 204 ? null : await response.json();
  return { status: response.status, data, headers: response.headers };
}
async function login(email: string, role = "driver") {
  const value = await request("/api/auth/login", "POST", {
    email,
    password: demoPassword,
    role,
  });
  assert.equal(value.status, 200);
  return value.data;
}

before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  pool = createPool(connection, schema);
  await migrate(pool);
  await seed(pool, demoPassword, demoPassword);
  server = createApp(pool, {
    origins: ["http://localhost:5173"],
    AUTH_TTL_SECONDS: 3600,
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  base = `http://127.0.0.1:${address.port}`;
  driver = await login("driver@energotransport.test");
  operator = await login("operator@energotransport.test", "operator");
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (pool) await pool.end();
  // Only the randomly named schema created by THIS test run can be removed.
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});
import {
  readForest,
  verifyForest,
  calculateSimulatorForecast,
  runSimulatorForecast,
} from "../src/modules/operator/simulator-forecast.js";
import {
  simulateHistory,
  simulateHour,
  makeFeatures,
  HOUR,
} from "../src/modules/operator/simulator-history.js";
import { predictForest } from "../src/modules/operator/forest-runtime.js";
import { randomUUID } from "node:crypto";
const origin = Date.parse("2026-12-05T17:00:00Z");

test("SIM00: deterministic closed-hour history includes confirmed zero idle, never zero-filled gaps", () => {
  const rows = simulateHistory(origin);
  assert.equal(rows.length, 336);
  assert.deepEqual(rows, simulateHistory(origin));
  assert(
    rows.some(
      (r) => r.confirmedIdle && r.powerKw === 0 && r.observedSeconds === 3600,
    ),
  );
  assert(
    rows.some(
      (r) => r.quality === "missing" && r.powerKw === null && !r.confirmedIdle,
    ),
  );
  assert(rows.some((r) => r.quality === "partial" && r.powerKw === null));
  for (const r of rows) assert(Date.parse(r.end) <= origin);
  assert.throws(() => simulateHour(origin + 1));
});
test("SIM01: future loads/qualities cannot alter inputs, hash, predictions or baselines; delayed values are unavailable", async () => {
  const rows = simulateHistory(origin),
    model = await readForest();
  const expected = calculateSimulatorForecast(model, rows, origin);
  const future = {
    ...simulateHour(origin + HOUR),
    powerKw: 999999,
    quality: "partial" as const,
  };
  assert.deepEqual(
    calculateSimulatorForecast(model, [future, ...rows], origin),
    expected,
  );
  const delayed = rows.map((r) => ({
    ...r,
    availableAt:
      r.quality === "complete" ? new Date(origin + HOUR).toISOString() : null,
  }));
  const x = makeFeatures(delayed, origin, 24);
  assert.equal(x[10], 1);
  assert.equal(x[24], null);
  assert.throws(
    () => calculateSimulatorForecast(model, delayed, origin),
    /NEEDS_MORE_DATA/,
  );
  const nulls = Array.from({ length: 28 }, () => null);
  assert(Number.isFinite(predictForest(model, [nulls])[0]));
});
let first: any;
test("SIM02: migrate repeats; POST performs real 24h inference at DB current origin and persists isolated history/result", async () => {
  await migrate(pool);
  const before = Date.now();
  first = await request(
    "/api/operator/forecast/simulator",
    "POST",
    {},
    operator.token,
  );
  assert.equal(first.status, 200);
  assert.equal(first.data.status, "ready");
  const f = first.data.forecast;
  assert.equal(f.source, "simulator");
  assert.equal(f.mode, "dynamic_inference");
  assert.equal(f.points.length, 24);
  assert(Date.parse(f.generatedAt) >= before - 1000);
  assert.equal(
    Date.parse(f.origin),
    Math.floor(Date.parse(f.generatedAt) / HOUR) * HOUR,
  );
  for (const [i, p] of f.points.entries()) {
    assert.equal(p.h, i + 1);
    assert.equal(Date.parse(p.time), Date.parse(f.origin) + (i + 1) * HOUR);
    assert(p.powerKw >= 0 && Number.isFinite(p.powerKw));
  }
  assert.equal(
    (await pool.query("SELECT count(*)::int n FROM ml_simulator_hours")).rows[0]
      .n,
    336,
  );
  assert(f.history.confirmedIdleHours > 0);
  assert(f.history.missing > 0);
  assert.equal(
    (await pool.query("SELECT count(*)::int n FROM simulator_forecast_runs"))
      .rows[0].n,
    1,
  );
  await assert.rejects(pool.query("UPDATE ml_simulator_hours SET power_kw=0"), {
    code: "23514",
  });
  await assert.rejects(pool.query("DELETE FROM simulator_forecast_runs"), {
    code: "23514",
  });
});
test("SIM03: repeated and concurrent requests compute identical points/inputHash, new persisted run IDs", async () => {
  const requests = await Promise.all(
    [0, 1].map(() =>
      request(
        "/api/operator/forecast/simulator",
        "POST",
        { origin: first.data.forecast.origin },
        operator.token,
      ),
    ),
  );
  for (const r of requests) {
    assert.equal(r.status, 200);
    assert.notEqual(r.data.runId, first.data.runId);
    assert.deepEqual(r.data.forecast.points, first.data.forecast.points);
    assert.equal(r.data.forecast.inputHash, first.data.forecast.inputHash);
  }
  assert.notEqual(requests[0].data.runId, requests[1].data.runId);
});
test("SIM04: saved forecast survives a real Node process restart and login", async () => {
  const url = new URL(connection!);
  url.searchParams.set("options", `-c search_path=${schema},public`);
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "0",
      DATABASE_URL: url.toString(),
      DATABASE_URL_UNPOOLED: url.toString(),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const address = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Startup timeout")),
        15000,
      );
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Child exited"));
      });
      child.stdout!.on("data", (c) => {
        const m = String(c).match(
          /API listening on (http:\/\/127\.0\.0\.1:\d+)/,
        );
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
    });
    const auth = await fetch(address + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "operator@energotransport.test",
        password: demoPassword,
        role: "operator",
      }),
    });
    assert.equal(auth.status, 200);
    const token = ((await auth.json()) as any).token;
    const r = await fetch(address + "/api/operator/forecast/simulator", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(r.status, 200);
    const saved = (await r.json()) as any;
    assert.deepEqual(saved.forecast.points, first.data.forecast.points);
    const result = await fetch(address + "/api/operator/forecast/simulator", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ origin: first.data.forecast.origin }),
    });
    assert.equal(result.status, 200);
    assert.deepEqual(
      ((await result.json()) as any).forecast.points,
      first.data.forecast.points,
    );
  } finally {
    child.kill();
  }
});
test("SIM05: strict inputs, future/old/unaligned origin refused; operator role required", async () => {
  assert.equal((await request("/api/operator/forecast/simulator")).status, 401);
  assert.equal(
    (
      await request(
        "/api/operator/forecast/simulator",
        "POST",
        {},
        driver.token,
      )
    ).status,
    403,
  );
  for (const body of [
    { origin: new Date(Date.now() + 2 * HOUR).toISOString() },
    { origin: "2020-01-01T00:00:00Z" },
    {
      origin: new Date(Math.floor(Date.now() / HOUR) * HOUR + 1).toISOString(),
    },
    { price: 0 },
    { features: [] },
    { source: "actual" },
  ])
    assert.equal(
      (
        await request(
          "/api/operator/forecast/simulator",
          "POST",
          body,
          operator.token,
        )
      ).status,
      400,
    );
  assert.equal(
    (
      await request(
        "/api/operator/forecast/simulator?origin=now",
        "GET",
        undefined,
        operator.token,
      )
    ).status,
    400,
  );
});
test("SIM06: organization isolation; GET never generates a forecast for an empty organization", async () => {
  const org = randomUUID();
  await pool.query(
    "INSERT INTO organizations(id,name,network_limit_kw) VALUES($1,'Other Simulator',100)",
    [org],
  );
  await pool.query(
    "INSERT INTO users(email_normalized,password_hash,name,role,organization_id) SELECT 'simulator.other@test.test',password_hash,'Other','operator',$1 FROM users WHERE id=$2",
    [org, operator.user.id],
  );
  const foreign = await login("simulator.other@test.test", "operator");
  const empty = await request(
    "/api/operator/forecast/simulator",
    "GET",
    undefined,
    foreign.token,
  );
  assert.equal(empty.data.forecast, null);
  assert.equal(empty.data.status, "not_calculated");
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM ml_simulator_hours WHERE organization_id=$1",
        [org],
      )
    ).rows[0].n,
    0,
  );
  const other = await request(
    "/api/operator/forecast/simulator",
    "POST",
    {},
    foreign.token,
  );
  assert.equal(other.status, 200);
  assert.notEqual(other.data.runId, first.data.runId);
});
test("SIM07: transaction rollback does not leave generated history after interrupted save", async () => {
  const org = randomUUID();
  await pool.query(
    "INSERT INTO organizations(id,name,network_limit_kw) VALUES($1,'Rollback Simulator',100)",
    [org],
  );
  await pool.query(
    "CREATE FUNCTION test_fail_forecast() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected save failure'; END; $$; CREATE TRIGGER test_fail BEFORE INSERT ON simulator_forecast_runs FOR EACH ROW EXECUTE FUNCTION test_fail_forecast()",
  );
  try {
    await assert.rejects(
      runSimulatorForecast(pool, org),
      /injected save failure/,
    );
  } finally {
    await pool.query(
      "DROP TRIGGER test_fail ON simulator_forecast_runs; DROP FUNCTION test_fail_forecast()",
    );
  }
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM ml_simulator_hours WHERE organization_id=$1",
        [org],
      )
    ).rows[0].n,
    0,
  );
});
test("SIM08: inference cannot modify live sessions, financial or Grid state; actual remains honestly insufficient", async () => {
  const tables = [
    "charging_sessions",
    "payments",
    "session_measurements",
    "session_settlements",
    "grid_states",
    "power_commands",
    "session_power_history",
    "power_measurements",
  ];
  const snapshot = () =>
    Promise.all(
      tables.map(
        async (t) =>
          (
            await pool.query(
              `SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') data FROM ${t} x`,
            )
          ).rows[0].data,
      ),
    );
  const before = await snapshot();
  await runSimulatorForecast(pool, demoOrganizationId);
  assert.deepEqual(await snapshot(), before);
  const actual = await request(
    "/api/operator/forecast",
    "GET",
    undefined,
    operator.token,
  );
  assert.equal(actual.data.readiness, "NEEDS_MORE_DATA");
  assert.equal(actual.data.forecast, null);
});
test("SIM09: tampered tree export is rejected before inference; no user-supplied executable model", async () => {
  const model = await readForest();
  assert.throws(
    () =>
      verifyForest(JSON.stringify({ ...model, imputer: Array(28).fill(0) })),
    /Untrusted forest/,
  );
  assert.throws(
    () => verifyForest('{"format":"execute-code"}'),
    /Untrusted forest/,
  );
  assert.throws(
    () => predictForest(model, [[Infinity, ...Array(27).fill(0)]]),
    /Nonfinite/,
  );
});
test("SIM10: selected previous origin produces new horizons and recomputed inputs, not redated replay points", async () => {
  const previous = new Date(
    Date.parse(first.data.forecast.origin) - HOUR,
  ).toISOString();
  const r = await request(
    "/api/operator/forecast/simulator",
    "POST",
    { origin: previous },
    operator.token,
  );
  assert.equal(r.status, 200);
  assert.equal(r.data.forecast.origin, previous);
  assert.notEqual(r.data.forecast.inputHash, first.data.forecast.inputHash);
  assert.notDeepEqual(
    r.data.forecast.points.map((p: any) => p.powerKw),
    first.data.forecast.points.map((p: any) => p.powerKw),
  );
  assert.equal(
    r.data.forecast.points[23].time,
    new Date(Date.parse(previous) + 24 * HOUR).toISOString(),
  );
});
