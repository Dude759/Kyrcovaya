import "./setup";
import { readFileSync } from "node:fs";
import { it, beforeEach, afterEach, vi, expect } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
vi.mock("../src/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/api")>()),
  apiMode: "http",
}));
import { api } from "../src/services/api";
import { ForecastPanel } from "../src/components/ForecastPanel";
import * as format from "../src/utils/format";
const bundle = JSON.parse(
  readFileSync("../backend/assets/demo-forecast.json", "utf8"),
);
beforeEach(() => {
  vi.spyOn(api, "forecastSimulator").mockResolvedValue({
    status: "not_calculated",
    forecast: null,
  });
  vi.spyOn(api, "forecastStatus").mockResolvedValue({
    status: "insufficient_data",
    readiness: "NEEDS_MORE_DATA",
    source: "actual",
    forecast: null,
    reason: "Рабочая сеть NEEDS_MORE_DATA",
    quality: { completeStationHours: 0, stationHours: 912 },
  });
  vi.spyOn(api, "forecastDemo").mockResolvedValue({
    status: "ready",
    historical: true,
    staleForCurrentNetwork: true,
    forecast: bundle,
    warning: "Synthetic only",
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const show = (path = "/operator") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ForecastPanel forecast={null} networkLimit={0} />
    </MemoryRouter>,
  );
it("actual insufficiency and automatically loaded historical experiment are separate", async () => {
  show();
  await screen.findByText("NEEDS_MORE_DATA · Недостаточно полных данных");
  expect(api.forecastDemo).toHaveBeenCalledTimes(1);
  await screen.findByText(/Synthetic · исторический replay/);
  expect(screen.getByText(/2026-05-02T00:00:00Z/)).toBeTruthy();
  expect(
    screen.getByText(/Качество на реальной сети не подтверждено/),
  ).toBeTruthy();
  expect(screen.getByText("RandomForestRegressor")).toBeTruthy();
  expect(screen.getByText("Weekly baseline")).toBeTruthy();
  expect(screen.getByText("Last observation")).toBeTruthy();
  expect(screen.getAllByRole("option").length).toBe(25);
  expect(screen.queryByText(/Infinity/)).toBeNull();
});
it("historical replay survives page URL reload; source and time never become today", async () => {
  show("/operator?forecast=demo");
  await screen.findByText(/Synthetic · исторический replay/);
  expect(screen.getByText(new RegExp(bundle.modelVersion))).toBeTruthy();
  expect(screen.getByText(/Origin: 2026-05-02/)).toBeTruthy();
  expect(screen.getByText(/не прогноз на текущую дату/)).toBeTruthy();
  expect(
    screen.getByText(/Это покрытие данных, не процент точности/),
  ).toBeTruthy();
});
it("access or network errors are visible without invented forecast", async () => {
  vi.mocked(api.forecastDemo).mockRejectedValue(
    new Error("Учебный эксперимент организации не найден."),
  );
  show("/operator?forecast=demo");
  await screen.findByText("Учебный эксперимент организации не найден.");
  expect(
    screen.queryByRole("img", { name: /Прогноз нагрузки на сутки/ }),
  ).toBeNull();
  expect(
    screen.getByText("NEEDS_MORE_DATA · Недостаточно полных данных"),
  ).toBeTruthy();
});

it("exports all historical UTC hours with model provenance and nullable baselines", async () => {
  const exported = vi.spyOn(format, "downloadCsv").mockImplementation(() => {});
  const example = structuredClone(bundle);
  example.points[0].weeklyKw = null;
  vi.mocked(api.forecastDemo).mockResolvedValue({
    status: "ready",
    historical: true,
    staleForCurrentNetwork: true,
    forecast: example,
    warning: "Synthetic only",
  });
  show("/operator?forecast=demo");
  await screen.findByText(/Synthetic · исторический replay/);
  fireEvent.click(screen.getByRole("button", { name: "Экспорт прогноза" }));
  const [filename, rows] = exported.mock.calls[0];
  expect(filename).toBe("load-forecast.csv");
  expect(rows).toHaveLength(25);
  expect(rows[0]).toContain("Время (UTC)");
  for (const [i, point] of example.points.entries()) {
    expect(rows[i + 1]).toEqual([
      point.time,
      point.powerKw,
      "synthetic",
      example.origin,
      example.modelVersion,
      example.generatedAt,
      point.lastKw ?? "",
      point.weeklyKw ?? "",
    ]);
  }
  expect(rows[1][7]).toBe("");
  expect(rows[24][0]).toBe("2026-05-03T00:00:00Z");
});

it("default analytics shows all 24 trained model points while actual is still loading", async () => {
  let finish!: (value: Awaited<ReturnType<typeof api.forecastStatus>>) => void;
  vi.mocked(api.forecastStatus).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  show();
  await screen.findByRole("img", { name: /исторический synthetic/ });
  expect(screen.getAllByRole("option")).toHaveLength(25);
  expect(screen.getByText(bundle.modelVersion, { exact: false })).toBeTruthy();
  expect(screen.getByText("53.528")).toBeTruthy();
  expect(screen.getByText("75.716")).toBeTruthy();
  expect(screen.getByText("Проверяем данные рабочей сети…")).toBeTruthy();
  finish({
    status: "insufficient_data",
    readiness: "NEEDS_MORE_DATA",
    source: "actual",
    forecast: null,
    reason: "Недостаточно истории имитатора",
    quality: { completeStationHours: 0, stationHours: 912 },
  });
  await screen.findByText("NEEDS_MORE_DATA · Недостаточно полных данных");
  expect(
    screen.getByRole("region", { name: "Прогноз рабочей сети" }),
  ).toBeTruthy();
});

it("actual API failure is visible and does not block or replace the synthetic model", async () => {
  vi.mocked(api.forecastStatus).mockRejectedValue(
    new Error("Рабочая сеть: сервер недоступен"),
  );
  show();
  await screen.findByRole("img", { name: /исторический synthetic/ });
  await screen.findByText("Рабочая сеть: сервер недоступен");
  expect(screen.getByText("Статус рабочей сети недоступен")).toBeTruthy();
  expect(
    screen.queryByText("NEEDS_MORE_DATA · Недостаточно полных данных"),
  ).toBeNull();
  expect(screen.getByText(/Origin: 2026-05-02/)).toBeTruthy();
});

it("retries a failed default experiment without requiring an actual network refresh", async () => {
  vi.mocked(api.forecastDemo).mockRejectedValueOnce(
    new Error("Доверенный артефакт прогноза недоступен."),
  );
  show();
  await screen.findByText("Доверенный артефакт прогноза недоступен.");
  expect(
    screen.queryByRole("img", { name: /Прогноз нагрузки на сутки/ }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Обновить учебный эксперимент" }),
  );
  await screen.findByRole("img", { name: /исторический synthetic/ });
  expect(api.forecastDemo).toHaveBeenCalledTimes(2);
  expect(api.forecastStatus).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByText("Доверенный артефакт прогноза недоступен."),
  ).toBeNull();
  expect(
    screen.getByText("NEEDS_MORE_DATA · Недостаточно полных данных"),
  ).toBeTruthy();
});

it("failed refresh preserves the previously fetched experiment and its CSV provenance", async () => {
  show();
  await screen.findByRole("img", { name: /исторический synthetic/ });
  vi.mocked(api.forecastDemo).mockRejectedValue(
    new Error("Ответ сервера потерян"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Обновить учебный эксперимент" }),
  );
  await screen.findByText("Ответ сервера потерян");
  expect(
    screen.getByText(/Отображён ранее загруженный исторический результат/),
  ).toBeTruthy();
  expect(
    screen.getByRole("img", { name: /исторический synthetic/ }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Экспорт прогноза" })).toBeTruthy();
  expect(screen.getByText(/Origin: 2026-05-02/)).toBeTruthy();
});

it("plain analytics URL restores the trained experiment after unmount and reload", async () => {
  const first = show();
  await screen.findByRole("img", { name: /исторический synthetic/ });
  first.unmount();
  show();
  await screen.findByRole("img", { name: /исторический synthetic/ });
  expect(api.forecastDemo).toHaveBeenCalledTimes(2);
  expect(screen.getAllByRole("option")).toHaveLength(25);
  expect(
    screen.getByText("NEEDS_MORE_DATA · Недостаточно полных данных"),
  ).toBeTruthy();
});
