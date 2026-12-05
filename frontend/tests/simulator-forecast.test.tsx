import "./setup";
import { readFileSync } from "node:fs";
import { it, beforeEach, afterEach, vi, expect } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  simulateHistory,
  makeFeatures,
} from "../../backend/src/modules/operator/simulator-history";
import { predictForest } from "../../backend/src/modules/operator/forest-runtime";
vi.mock("../src/services/api", async (original) => ({
  ...(await original<typeof import("../src/services/api")>()),
  apiMode: "http",
}));
import { api } from "../src/services/api";
import { ForecastPanel } from "../src/components/ForecastPanel";
import type { Forecast } from "../src/types/domain";
import * as format from "../src/utils/format";
const bundle = JSON.parse(
  readFileSync("../backend/assets/demo-forecast.json", "utf8"),
);
const model = JSON.parse(
  readFileSync("../backend/assets/forest-v1.json", "utf8"),
);
const origin = Date.parse("2026-12-05T17:00:00Z"),
  rows = simulateHistory(origin);
const predicted = predictForest(
  model,
  Array.from({ length: 24 }, (_, i) => makeFeatures(rows, origin, i + 1)),
);
const forecast: Forecast = {
  source: "simulator",
  mode: "dynamic_inference",
  modelVersion: model.modelVersion,
  origin: new Date(origin).toISOString(),
  generatedAt: "2026-12-05T17:20:00.000Z",
  inputHash: "a".repeat(64),
  scenarioVersion: "hourly-teaching-network-v1",
  points: predicted.map((powerKw, i) => ({
    time: new Date(origin + (i + 1) * 3600000).toISOString(),
    powerKw,
    lastKw: 12,
    weeklyKw: i ? 24 : null,
  })),
  history: {
    firstEnd: rows[0].end,
    lastEnd: rows.at(-1)!.end,
    hours: 336,
    complete: 328,
    partial: 6,
    missing: 3,
    confirmedIdleHours: 40,
  },
};
beforeEach(() => {
  vi.spyOn(api, "forecastSimulator").mockResolvedValue({
    status: "not_calculated",
    forecast: null,
  });
  vi.spyOn(api, "recalculateSimulator").mockResolvedValue({
    status: "ready",
    runId: "new-run",
    forecast,
  });
  vi.spyOn(api, "forecastDemo").mockResolvedValue({
    status: "ready",
    historical: true,
    staleForCurrentNetwork: true,
    forecast: bundle,
    warning: "Synthetic",
  });
  vi.spyOn(api, "forecastStatus").mockResolvedValue({
    status: "insufficient_data",
    readiness: "NEEDS_MORE_DATA",
    source: "actual",
    forecast: null,
    reason: "Actual недостаточно",
    quality: { completeStationHours: 0, stationHours: 100 },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const show = () =>
  render(
    <MemoryRouter>
      <ForecastPanel forecast={null} networkLimit={0} />
    </MemoryRouter>,
  );
const panel = () =>
  within(
    screen.getByRole("region", { name: "Динамический прогноз симулятора" }),
  );
it("current operator can calculate 24 new simulator horizons, with model/date/units while actual stays insufficient", async () => {
  show();
  const button = await panel().findByRole("button", {
    name: "Пересчитать прогноз",
  });
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  await panel().findByRole("img", { name: /динамический simulator/ });
  expect(panel().getAllByRole("option")).toHaveLength(25);
  expect(panel().getByText(/2026-12-05T17:00:00.000Z/)).toBeTruthy();
  expect(panel().getByText(/2026-12-05T17:20:00.000Z/)).toBeTruthy();
  expect(panel().getByText(/динамический inference/)).toBeTruthy();
  expect(panel().queryByText(/Infinity|NaN|МВт/)).toBeNull();
  expect(
    screen.getByText("NEEDS_MORE_DATA · Недостаточно полных данных"),
  ).toBeTruthy();
  expect(api.recalculateSimulator).toHaveBeenCalledTimes(1);
});
it("saved server result restores after page remount without silently recalculating it", async () => {
  vi.mocked(api.forecastSimulator).mockResolvedValue({
    status: "ready",
    runId: "saved",
    forecast,
  });
  const first = show();
  await panel().findByRole("img", { name: /динамический simulator/ });
  first.unmount();
  show();
  await panel().findByRole("img", { name: /динамический simulator/ });
  expect(api.forecastSimulator).toHaveBeenCalledTimes(2);
  expect(api.recalculateSimulator).not.toHaveBeenCalled();
  expect(
    screen.getByRole("img", { name: /исторический synthetic/ }),
  ).toBeTruthy();
});
it("inference failure is explicit; historical success cannot masquerade as dynamic calculation", async () => {
  vi.mocked(api.recalculateSimulator).mockRejectedValue(
    new Error("Проверенная модель динамического прогноза недоступна."),
  );
  show();
  const button = await panel().findByRole("button", {
    name: "Пересчитать прогноз",
  });
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  await panel().findByText(
    "Проверенная модель динамического прогноза недоступна.",
  );
  expect(panel().queryByRole("img")).toBeNull();
  expect(
    screen.getByRole("img", { name: /исторический synthetic/ }),
  ).toBeTruthy();
});
it("failed repeat preserves previous calculated graph and its date with an explicit warning", async () => {
  vi.mocked(api.forecastSimulator).mockResolvedValue({
    status: "ready",
    runId: "saved",
    forecast,
  });
  vi.mocked(api.recalculateSimulator).mockRejectedValue(
    new Error("Сеть недоступна"),
  );
  show();
  await panel().findByRole("img");
  fireEvent.click(panel().getByRole("button", { name: "Пересчитать прогноз" }));
  await panel().findByText("Сеть недоступна");
  expect(panel().getByText(/Показан предыдущий расчёт/)).toBeTruthy();
  expect(panel().getByText(/2026-12-05T17:20:00.000Z/)).toBeTruthy();
  expect(panel().getByRole("img")).toBeTruthy();
});
it("a second click is disabled until the current calculation finishes", async () => {
  let finish!: (
    v: Awaited<ReturnType<typeof api.recalculateSimulator>>,
  ) => void;
  vi.mocked(api.recalculateSimulator).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  show();
  const button = await panel().findByRole("button", {
    name: "Пересчитать прогноз",
  });
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  fireEvent.click(button);
  expect(api.recalculateSimulator).toHaveBeenCalledTimes(1);
  expect(button.hasAttribute("disabled")).toBe(true);
  finish({ status: "ready", runId: "new", forecast });
  await panel().findByRole("img");
});
it("simulator CSV keeps all 24 UTC intervals and dynamic provenance separate from historical replay", async () => {
  vi.mocked(api.forecastSimulator).mockResolvedValue({
    status: "ready",
    runId: "saved",
    forecast,
  });
  const output = vi.spyOn(format, "downloadCsv").mockImplementation(() => {});
  show();
  await panel().findByRole("img");
  fireEvent.click(panel().getByRole("button", { name: "Экспорт прогноза" }));
  const [, csv] = output.mock.calls[0];
  expect(csv).toHaveLength(25);
  expect(csv[0]).toContain("Время (UTC)");
  expect(csv[1][2]).toBe("simulator");
  expect(csv[1][3]).toBe(forecast.origin);
  expect(csv[1][4]).toBe(model.modelVersion);
  expect(csv[24][0]).toBe("2026-12-06T17:00:00.000Z");
  expect(csv[1][7]).toBe("");
});
