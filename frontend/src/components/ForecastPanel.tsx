import { useEffect, useState } from "react";
import { useAction } from "../hooks/useAction";
import { useNow } from "../hooks/useNow";
import { api, apiMode } from "../services/api";
import type { Forecast } from "../types/domain";
import { dateTime } from "../utils/format";
import { ErrorMessage } from "./Feedback";
import { LoadForecast } from "./LoadForecast";

export function ForecastPanel(props: {
  forecast: Forecast | null;
  networkLimit: number;
}) {
  return apiMode === "http" ? (
    <ServerForecastPanel />
  ) : (
    <MockForecastPanel {...props} />
  );
}
// Each protected read has its own lifecycle: unavailable actual data must not
// prevent the saved experiment from loading, and neither response is a fallback.
function useForecastRead<T>(read: () => Promise<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void read()
      .then((result) => {
        if (!cancelled) setValue(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setError(
            cause instanceof Error ? cause.message : "Прогноз недоступен",
          );
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [read, revision]);
  return {
    value,
    busy,
    error,
    refresh: () => {
      setBusy(true);
      setError("");
      setRevision((n) => n + 1);
    },
  };
}

function ServerForecastPanel() {
  const experiment = useForecastRead(api.forecastDemo);
  const actual = useForecastRead(api.forecastStatus);
  const demo = experiment.value?.forecast;
  const status = actual.value;
  return (
    <section className="record-card forecast-container" aria-label="ML-прогноз">
      <div className="forecast-experiment-intro">
        <div>
          <span className="forecast-source-label">Учебный ML-эксперимент</span>
          <p>
            Сохранённый результат обученной RandomForest на синтетических
            данных. Исторический replay, не прогноз на текущую дату.
          </p>
        </div>
        <button
          className="button button--outline"
          disabled={experiment.busy}
          onClick={experiment.refresh}
        >
          {experiment.busy
            ? "Загружаем эксперимент…"
            : "Обновить учебный эксперимент"}
        </button>
      </div>
      <div aria-busy={experiment.busy}>
        <ErrorMessage message={experiment.error} />
        {experiment.error && demo && (
          <p className="forecast-warning" role="status">
            Отображён ранее загруженный исторический результат. Повторный запрос
            не удался; версия модели и даты сохранены.
          </p>
        )}
        {experiment.busy && !demo && (
          <p role="status">Загрузка исторического прогноза…</p>
        )}
        {demo && <LoadForecast forecast={demo} networkLimit={0} />}
        {!demo && !experiment.busy && (
          <p>Учебный эксперимент недоступен. Повторите запрос к серверу.</p>
        )}
      </div>
      <p className="forecast-provenance-note">
        Качество на реальной сети не подтверждено. Новый расчёт на сервере не
        запускается; исторический прогноз не управляет Grid Dispatch.
      </p>
      <section
        className="forecast-actual"
        aria-label="Прогноз рабочей сети"
        aria-busy={actual.busy}
      >
        <div className="forecast-actual-heading">
          <h3>Прогноз рабочей сети</h3>
          <p role="status">
            {status
              ? "NEEDS_MORE_DATA · Недостаточно полных данных"
              : actual.busy
                ? "Проверяем данные рабочей сети…"
                : "Статус рабочей сети недоступен"}
          </p>
        </div>
        {status && (
          <>
            <p>{status.reason}</p>
            <p>
              Полных станционных часов: {status.quality.completeStationHours} из{" "}
              {status.quality.stationHours}. Достоверного прогноза рабочей сети
              нет.
            </p>
          </>
        )}
        <ErrorMessage message={actual.error} />
        {actual.error && status && (
          <p>Показан предыдущий статус рабочей сети.</p>
        )}
        <button
          className="button button--outline"
          disabled={actual.busy}
          onClick={actual.refresh}
        >
          Проверить доступность прогноза
        </button>
      </section>
    </section>
  );
}
function MockForecastPanel({
  forecast,
  networkLimit,
}: {
  forecast: Forecast | null;
  networkLimit: number;
}) {
  const [updated, setUpdated] = useState<Forecast | null | undefined>(
    undefined,
  );
  const action = useAction();
  const now = useNow();
  const current = updated === undefined ? forecast : updated;
  const stale = current && now - Date.parse(current.generatedAt) > 3600000;
  async function reload(
    scenario: "ready" | "error" | "empty" | "stale" = "ready",
  ) {
    await action.run(async () => setUpdated(await api.forecast(scenario)));
  }
  return (
    <div className="forecast-container" aria-busy={action.busy}>
      <div className="forecast-update">
        <span role="status">
          {action.busy
            ? "Обновляем прогноз…"
            : current
              ? `Последний расчёт: ${dateTime(current.generatedAt)}`
              : "Прогноз ещё не рассчитан"}
        </span>
        <button
          className="button button--outline"
          disabled={action.busy}
          onClick={() => void reload()}
        >
          {action.busy
            ? "Обновляем…"
            : action.error
              ? "Повторить расчёт"
              : "Обновить прогноз"}
        </button>
      </div>
      <ErrorMessage message={action.error} />
      {action.error && current && (
        <p className="forecast-warning">
          Отображён предыдущий расчёт. Его значения могут быть неактуальны.
        </p>
      )}
      {stale && (
        <p className="forecast-warning" role="status">
          Прогноз устарел: с момента расчёта прошло больше часа. Обновите его
          перед распределением мощности.
        </p>
      )}
      <LoadForecast forecast={current} networkLimit={networkLimit} />
      {apiMode === "mock" && (
        <details className="demo-controls">
          <summary>Проверить состояния прогноза · демо</summary>
          <div className="checkout-actions">
            <button
              className="button button--outline"
              disabled={action.busy}
              onClick={() => void reload("error")}
            >
              Ошибка расчёта
            </button>
            <button
              className="button button--outline"
              disabled={action.busy}
              onClick={() => void reload("empty")}
            >
              Нет данных
            </button>
            <button
              className="button button--outline"
              disabled={action.busy}
              onClick={() => void reload("stale")}
            >
              Устаревший прогноз
            </button>
          </div>
        </details>
      )}
    </div>
  );
}
