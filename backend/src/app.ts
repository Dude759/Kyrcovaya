import { gridRoutes } from "./modules/operator/grid.js";
import { forecastRoutes } from "./modules/operator/forecast.js";
import { simulatorForecastRoutes } from "./modules/operator/simulator-forecast.js";
import { dispatchRoutes } from "./modules/sessions/power.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import type { Config } from "./config/env.js";
import type { Database } from "./db/pool.js";
import { errorHandler, HttpError } from "./middleware/errors.js";
import { authRoutes } from "./modules/auth/routes.js";
import { authenticate, operatorOnly } from "./modules/auth/middleware.js";
import { userRoutes } from "./modules/users/routes.js";
import { catalogRoutes } from "./modules/catalog/routes.js";
import { workspaceRoutes } from "./modules/workspace/routes.js";
import { availabilityRoutes } from "./modules/reservations/availability.js";
import { sessionRoutes } from "./modules/sessions/routes.js";
import { operatorRoutes } from "./modules/operator/routes.js";
import { monitoringRoutes } from "./modules/operator/monitoring-routes.js";
import { bookingRoutes } from "./modules/bookings/routes.js";
import {
  paymentRoutes,
  testProviderRoutes,
  webhookRoute,
} from "./modules/payments/routes.js";

export function createApp(
  pool: Database,
  config: Pick<Config, "origins" | "AUTH_TTL_SECONDS"> &
    Partial<
      Pick<
        Config,
        | "TRUST_PROXY_HOPS"
        | "PUBLIC_DEMO"
        | "PAYMENT_PUBLIC_ORIGIN"
        | "PAYMENT_WEBHOOK_SECRET"
        | "GRID_FRESHNESS_SECONDS"
      >
    > & { PAYMENT_HOLD_TTL_SECONDS?: number },
) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY_HOPS ?? 0);
  app.use(helmet());
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const paymentOptions =
    config.PAYMENT_PUBLIC_ORIGIN && config.PAYMENT_WEBHOOK_SECRET
      ? {
          publicOrigin: config.PAYMENT_PUBLIC_ORIGIN,
          secret: config.PAYMENT_WEBHOOK_SECRET,
          holdTtlSeconds: config.PAYMENT_HOLD_TTL_SECONDS,
        }
      : undefined;
  // Same-origin provider form uses a scoped capability, not user cookies or general API CORS.
  app.use("/api/test-payments", testProviderRoutes(pool, paymentOptions));
  app.use(
    cors({
      origin(origin, done) {
        if (!origin || config.origins.includes(origin)) done(null, true);
        else done(new HttpError(403, "Источник запроса не разрешён."));
      },
      methods: ["GET", "POST", "PATCH", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    }),
  );
  app.use(
    "/api/integrations/payments/test/events",
    webhookRoute(pool, paymentOptions),
  );
  app.use(express.json({ limit: "16kb" }));
  app.get(["/health", "/api/health"], (_req, res) => {
    res.json({ status: "ok", version: "0.11.0" });
  });
  app.get(["/ready", "/api/ready"], async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ message: "База данных недоступна." });
    }
  });
  app.use("/api/auth", authRoutes(pool, config.AUTH_TTL_SECONDS));
  app.use("/api/stations", availabilityRoutes(pool));
  app.use("/api/stations", catalogRoutes(pool));
  const unavailable = () => {
    throw new HttpError(
      501,
      "Функция ещё не подключена к серверу. В этой версии доступны профиль, настройки и каталог станций.",
    );
  };
  app.post(["/api/auth/recovery", "/api/auth/reset"], unavailable);
  app.use(
    "/api",
    authenticate(pool),
    userRoutes(pool, config.PUBLIC_DEMO === "true"),
    workspaceRoutes(pool, paymentOptions),
  );
  app.use("/api/payments", paymentRoutes(pool, paymentOptions));
  app.use("/api/sessions", sessionRoutes(pool));
  app.use("/api/bookings", bookingRoutes(pool));
  app.use(
    "/api/operator",
    forecastRoutes(pool),
    simulatorForecastRoutes(pool),
    gridRoutes(pool, config.GRID_FRESHNESS_SECONDS ?? 60),
    dispatchRoutes(pool, config.GRID_FRESHNESS_SECONDS ?? 60),
    monitoringRoutes(pool),
    operatorRoutes(pool),
  );
  app.use("/api/operator", operatorOnly, unavailable);
  for (const path of [
    "/api/bookings",
    "/api/auth/password",
    "/api/auth/recovery",
    "/api/auth/reset",
  ])
    app.use(path, unavailable);
  app.use((_req, _res, next) => next(new HttpError(404, "Маршрут не найден.")));
  app.use(errorHandler);
  return app;
}
