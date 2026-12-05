# Энерготранспорт

Учебная платформа для мониторинга и управления зарядной инфраструктурой электромобилей.

[Открыть приложение](https://dude759.github.io/Kyrcovaya/) · [Запустить локально](backend/README.md)

[Проверить публичный API](https://energotransport-api-dude759.onrender.com/health)

Фронтенд: React, TypeScript и Vite. Есть отдельные кабинеты водителя и оператора, карта зарядных станций, бронирование, демонстрационная оплата и зарядка, управление мощностью и прогноз нагрузки.

## Запуск

```bash
cd frontend
npm ci
npm run dev
```

Приложение доступно по адресу `http://localhost:5173`.

## Демоаккаунты

| Роль | Почта | Пароль |
| --- | --- | --- |
| Водитель | driver@energotransport.test | Demo12345 |
| Оператор | operator@energotransport.test | Demo12345 |

Основное приложение на GitHub Pages подключено к Express API на Render и PostgreSQL 17 в Neon. Сервер обслуживает регистрацию/вход, профиль, настройки, каталог из восьми станций и 44 физических портов. Данные общие и сохраняются после перезапуска API; настоящая Яндекс Карта строится по каталогу БД. Stage 3C атомарно подтверждает оплаченный тестовый заказ, резерв физического порта и бронь. Поздний успех обрабатывается через сохраняемую компенсацию и квитанцию тестового возврата. Stage 3D добавляет серверный имитатор зарядки, показания PostgreSQL, подтверждённую остановку, итоговый счёт и тестовый возврат остатка. Деньги не списываются, настоящая станция не подключена; Stage5A/5B добавляют Grid-имитатор и подтверждаемый Dispatch, Stage6A/6B — аудит данных и обученный synthetic RF с историческим offline replay. Stage 8 добавляет отдельный динамический inference в Node на воспроизводимой учебной сети, с 24 новыми горизонтами и сохранением результата. Actual прогноз пока NEEDS_MORE_DATA. Подробности — docs/testing/stage8-dynamic-forecast.md. Stage 3E закрывает отмену и неявку без штрафов с отдельным полным тестовым возвратом. Первый запрос после простоя может занять около минуты.

Локальный полный mock остаётся отдельным режимом для проверки будущих сценариев; при ошибке публичного API сайт не подменяет серверные данные локальной демонстрацией. Для локального сервера — [инструкция Backend v0.6](backend/README.md) и `npm run dev:server` из frontend. В HTTP-режиме открыто оформление тестовой брони; Checkout переводит в раздел бронирований. Сервер сохраняет конкретный физический порт и предварительную сумму. Прямой POST bookings не обходит оплату.

## Документация

- [Публичная демонстрация и правило завершения этапов](docs/public-demo.md)
- [Stage 2B: публичный протокол](docs/testing/public-results.md)
- [Stage 3A: Reservation Core и проверка PostgreSQL-конкуренции](docs/testing/reservation-results.md)
- [Stage 3B: Test Payments и протокол P00–P19](docs/testing/payment-results.md)
- [Stage 3C: атомарная бронь, возврат и протокол F00–F21](docs/testing/booking-finalization-results.md)
- [Stage 3D: серверная зарядка и протокол C00–C31](docs/testing/charging-results.md)
- [Stage 3E: отмена/no-show и протокол L00–L25](docs/testing/booking-lifecycle-results.md)
- [Общий план курсовой v1.8 и контрольные точки](docs/coursework-plan.md)
- [Анализ четырёх аналогов с официальными источниками](docs/analog-analysis.md)
- [Use-case: диаграмма и сценарии](docs/use-cases.md)
- [Персоны и карта боли](docs/personas-and-pain-map.md)
- [Тест-план и протоколы будущих проверок](docs/testing/test-plan.md)
- [Фронтенд и сценарии](frontend/README.md)
- [Backend v0.6: запуск, БД, seed и API](backend/README.md)
- [Фактические проверки backend](docs/testing/backend-results.md)
- [Публикация на GitHub Pages](docs/github-pages.md)
- [Контракт будущего API](docs/frontend-api-contract.md)
- [Сценарий демонстрации](docs/frontend-demo.md)
- [Требования к системе](docs/system-requirements.md)
- [Архитектура](docs/system-architecture.md)
- [Проектирование БД](docs/database-design.md)
- [Этапы реализации backend](docs/backend-implementation-plan.md)

Публикация на Pages выполняется автоматически после отправки изменений в `main`. Исходники сайта расположены в `frontend/`; конфигурация публикации — в `.github/workflows/pages.yml`.


### ML Stage 6B

[Модель, метрики всех24 горизонтов и воспроизведение](docs/testing/ml-model-results.md),
[ML workspace](ml/README.md), [аудит актуальности документации](docs/documentation-audit.md).
Оператор: «Аналитика» → «Открыть учебный ML-эксперимент». Это сохранённый synthetic
результат Python RF для origin2мая2026, не live прогноз на сегодня. Проверка real
network требует новых данных; ML не управляет Grid. Node runtime Render не меняется.
Статус публичной приёмки фиксируется в release PR; локальные PASS не закрывают этап.
