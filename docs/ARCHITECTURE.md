# Архитектура

## Блокировка при закрытии вне SL/TP

`finalizeTradeClose` передаёт в `closeTradeIfActive` блокировку `intuitive_intervention`.
Переход active → closed и вставка в `risk_locks` выполняются в одной транзакции только
победителем гонки закрытия. Импорт и пересчёт истории её не создают. Она не входит в
`MANAGED_TYPES`. Сервер возвращает для неё `dismissible: false` в списке админки
и отклоняет снятие. Дашборд и проверка входа получают ограничение через `resolveLocks`.

## Обзор

Один сервис на Railway (Node.js) + PostgreSQL. Сервис раздаёт статику PWA и предоставляет API.
Realtime — без поллинга: сервер держит WebSocket-соединения с BingX, клиент получает события по SSE.

```
┌─────────────────┐          ┌──────────────────────────────┐          ┌────────────┐
│  PWA (iPhone)   │   HTTPS  │   Node.js сервис (Railway)   │    WSS   │   BingX    │
│  React + Vite   │ ───────► │                              │ ───────► │            │
│                 │   REST   │  API (Fastify)               │  market  │  USDT-M    │
│  manifest.json  │ ◄─────── │  Risk Engine                 │  stream  │  Perpetual │
│  service worker │    SSE   │  BingX Connector             │ ───────► │  Futures   │
│                 │ ◄─────── │  Trade Tracker               │  account │            │
└─────────────────┘  events  │  Static (dist фронта)        │  stream  └────────────┘
                             └──────────────┬───────────────┘
                                            │ SQL
                                     ┌──────▼──────┐
                                     │ PostgreSQL  │
                                     │  (Railway)  │
                                     └─────────────┘
```

## Стек

| Слой | Выбор | Почему |
|---|---|---|
| Frontend | React + TypeScript + Vite, `vite-plugin-pwa` | Быстро, минимально, готовый PWA-манифест и SW |
| Стили | Tailwind CSS | Минимальный UI без библиотек компонентов |
| Backend | Node.js + TypeScript + Fastify | Лёгкий, быстрый, встроенный SSE через reply.raw |
| БД | PostgreSQL + Drizzle ORM | Railway из коробки; Drizzle — типобезопасно и без магии |
| Realtime BingX→сервер | WebSocket (market + account stream) | Официальный механизм, без поллинга |
| Realtime сервер→клиент | SSE (Server-Sent Events) | Проще WS, автопереподключение в браузере, хватает односторонних событий |
| Деплой | Railway: 1 сервис + Postgres | Монолит достаточен для одного пользователя |

## Структура репозитория (монорепо)

```
bablo/
├── docs/                  # эта документация
├── client/                # React PWA (две точки входа: index.html и journal.html)
│   └── src/
│       ├── screens/       # Dashboard, History, Admin
│       ├── components/
│       ├── api/           # типизированный клиент API + SSE (http.ts — общий транспорт)
│       └── journal/       # PWA «Bablo.Дневник»: свой бандл, экраны, api; из общего —
│                          # AuthGate (PIN), транспорт и токены-классы Tailwind
├── server/
│   └── src/
│       ├── api/           # HTTP-роуты (Fastify)
│       ├── bingx/         # REST-клиент + WS-коннектор BingX
│       ├── trades/        # оркестрация сделок (open/TP) + чистая математика (R/R, риск)
│       ├── risk/          # риск-движок: лестница уровней, дневные лимиты, ручные блокировки,
│       │                 # уведомления дня (чистая логика без I/O: ladder.ts, limits.ts,
│       │                 #  manualBlocks.ts, dayNotices.ts; I/O-обвязка: service.ts,
│       │                 #  manualBlocksService.ts, dayNoticesService.ts)
│       ├── tracker/       # трекинг активной сделки (MFE, безубыток)
│       ├── security/      # шифрование, PIN, сессии
│       ├── db/            # схема Drizzle, миграции, репозитории
│       ├── journal/       # журнал разбора сделок (schema, logic, repository, routes) —
│       │                 # изолированный контур: из основного только читает trades
│       └── events/        # внутренняя шина → SSE
└── package.json           # workspaces
```

## Модули сервера

### BingX Connector (`server/src/bingx`)
- REST: ордера (market — вход и ручное закрытие, LIMIT reduce-only — тейк, STOP_MARKET —
  рыночный стоп, STOP — стоп-лимит), плечо, тип маржи, баланс, listenKey.
- **Тейк — лимиткой с 16.11.2026** (решение пользователя): ордер сразу висит в стакане —
  мейкерская комиссия вместо тейкерской и исполнение не хуже цены TP; исполняется под
  своим же orderId, поэтому закрытие по тейку приходит в ORDER_TRADE_UPDATE надёжно.
  Плата: касание ≠ исполнение — при мгновенном развороте от цели тейк может остаться
  неисполненным. При переносах SL полных целей 1.9R/2R/3R используется STOP reduceOnly
  с одинаковыми price и stopPrice, MARK_PRICE и GTC. Исполнение по этому уровню
  не гарантировано. В bingx_order_ids.slType сохраняется тип стопа для восстановления
  при ошибке следующей замены. Отсутствие поля у старых записей означает STOP_MARKET.
- WS market (`wss://open-api-swap.bingx.com/swap-market`): подписка на цены только активных символов
  (последняя цена для дашборда; тик-поток для трекера, пока есть открытая сделка). GZIP, Ping→Pong.
- WS account (`...?listenKey=`): ACCOUNT_UPDATE, ORDER_TRADE_UPDATE. listenKey продлевается каждые 30 мин.
- **Известный нюанс BingX**: срабатывание условного STOP_MARKET может не приходить
  в ORDER_TRADE_UPDATE. Компенсация без поллинга: закрытие позиции детектится по ACCOUNT_UPDATE
  (позиция исчезла/обнулилась) + одиночный REST-запрос для уточнения деталей закрытия.
  Это событийная сверка, а не циклический опрос.
- **Поиск исполнившегося SL/TP вынесен в `realtime/filledOrder.ts`** (без зависимостей от
  `trades/`, чтобы не было цикла service ↔ reconcile). Им пользуются все пути, где нужно
  понять причину закрытия: сверка по ACCOUNT_UPDATE, ручное закрытие при уже закрытой
  позиции, разовая сверка при старте сервера и досверка по загрузке дашборда
  (`reconcileActiveTradeIfExchangeFlat` в manager.ts — когда ACCOUNT_UPDATE потерян при
  РАБОТАЮЩЕМ сервере и дашборд видит positionFlat; fire-and-forget, по завершении клиент
  обновляется через SSE-refresh, дубли гасятся in-flight флагом). Раньше в этом случае
  сделка висела «активной» до ручного «Закрыть», а причина записывалась как `external` —
  и выпадала из статистики и дневных лимитов (правки от 13.08 и 15.08.2026).
- **Баг №1 найден и исправлен 16.07.2026**: `GET /openApi/swap/v2/trade/order` у BingX (как
  и ответ `placeOrder`) оборачивает данные в `{ data: { order: {...} } }`, а не отдаёт поля
  ордера прямо в `data`. `getOrderStatus` в `bingx/client.ts` этого не учитывал — `status`
  всегда был `undefined`.
- **Баг №2 найден и исправлен 16.07.2026**: даже после фикса №1 точечный лукап ордера по
  `orderId` (`GET .../trade/order`) у BingX ненадёжен для STOP_MARKET/TAKE_PROFIT_MARKET
  (условных/trigger) ордеров — после срабатывания он может отдавать «order not exist» по
  исходному orderId (задокументированная особенность BingX). Из-за обоих багов REST-сверка
  (`reconcilePositionFlat`) практически никогда не могла определить, какой из SL/TP сработал,
  и почти всегда помечала закрытие как `"external"`, даже когда сделка реально закрылась по
  стопу/тейку — это искажало все инсайты и месячную статистику, завязанные на `closeReason`.
  Исправление: `findFilledSlOrTp` (`realtime/reconcile.ts`) сначала сканирует историю ордеров
  символа (`getOrderHistory` → `GET .../trade/allOrders`, окно от `openedAt` сделки до сейчас,
  максимум 7 дней — ограничение BingX) и ищет в списке нужный `orderId` — это надёжнее
  точечного лукапа для condition-ордеров. Точечный `getOrderStatus` остаётся запасным путём,
  если ордер почему-то не попал в список истории (лимит 500 записей на очень активном
  символе). Для восстановления уже закрытых "external"-сделок есть админ-эндпоинт
  `POST /admin/reclassify-trades` (`trades/reclassify.ts`) — использует ту же логику поиска
  и чинит `closeReason`/результат там, где BingX ещё хранит данные по ордеру.

- **Отказы биржи логируются целиком (04.11.2026)**: разбор ответа вынесен в `readEnvelope`
  (`bingx/client.ts`) — одна точка и для подписанных, и для публичных запросов. Ненулевой
  `code` и не-JSON тело (HTML от прокси, пустой ответ при 5xx) пишутся в лог вместе с путём,
  наружу уходит `BingXApiError` с кодом (`code -1` — ответ не JSON). Каждый шаг сделки
  дополнительно логирует причину через `logBingxFailure` (`trades/orders.ts`), а текст для
  пользователя собирается как «что делали: ответ биржи (код BingX N)». Проверка позиций в
  `checkCanOpenTrade` по-прежнему не блокирует торговлю при недоступном BingX, но пишет
  причину в лог. Повод: 04.11.2026 сделка по TIA дважды упала с 502, клиент показал «Запрос
  не выполнен», и в логах от обоих отказов не осталось ни кода, ни причины.
- **Отказ биржи отдаётся приложению со статусом 424, а не 502** (`EXCHANGE_ERROR_STATUS`,
  09.12.2026). Домен идёт через Cloudflare, а тот подменяет тело любого ответа 502/504
  своей страницей ошибки: текст причины от BingX до экрана не доходил никогда, и клиент
  показывал только «Запрос не выполнен (ошибка 502)» — так было и 04.11.2026, и с кнопкой
  «поменять тейк на 2R» 09.12.2026. 4xx Cloudflare пропускает как есть.
- **id ордеров BingX разбираются точно** (`bingx/json.ts`, `parseBingxJson`, 09.12.2026).
  Это 19-значные целые, а обычный `JSON.parse` превращает их в double, точный только до
  15–16 цифр: id молча становился «круглым» соседом (`2077751560515465193` →
  `…200`). Сравнения работали — обе стороны искажались одинаково, — но любой запрос ПО id
  уходил с чужим номером: отмена ордера не срабатывала, и «order not exist» от
  `getOrderStatus`, который раньше списывали на особенность биржи, был этим же. Теперь
  целые из 16+ цифр вне строковых литералов превращаются в строки ДО разбора — и в REST
  (`readEnvelope`), и в стриме ордеров (`realtime/accountStream.ts`).
  - **Совместимость со старыми записями.** У сделок, сохранённых до исправления, id в
    `bingx_order_ids` лежат округлёнными числами. Сравнение — только через `sameOrderId`
    (`bingx/orderId.ts`): две строки сравниваются точно, а если хоть одна сторона число —
    по double, как раньше. Поиск по множествам — через `orderIdLookupKeys` (точная и
    округлённая форма), иначе импорт истории перестал бы узнавать уже известные сделки.
  - **Отмена по сохранённому id** — `cancelOrderByStoredId` (`trades/orders.ts`): если
    прямая отмена не прошла, свой ордер ищется среди открытых (`getOpenOrders`) и
    отменяется по точному id. Через неё идут все отмены: замена стопа и тейка
    (`replaceConditionalOrder`), ручное закрытие, отмена «другой стороны» при закрытии.

### Risk Engine (`server/src/risk`)
- Чистые функции без I/O — легко тестировать.
- Вход: состояние (уровень, прогресс R, сделки дня, активная сделка) + заявка.
- Выход: allow / deny с причиной. Вызывается в API до любого обращения к BingX.
- Дневные окна считаются от настраиваемого «времени сброса» (07:00).

### Trade Tracker (`server/src/tracker`)
- Активен только при открытой сделке: подписан на тики цены, обновляет MFE,
  флаг пересечения безубытка. Пишет в БД инкрементально.
- При закрытии сделки фиксирует итог, считает R-результат, передаёт в Risk Engine
  (обновление прогресса уровня, дневных счётчиков, установка блокировок).

### Events → SSE (`server/src/events`)
- Внутренняя шина (EventEmitter): `price.updated`, `trade.opened`, `trade.closed`,
  `lock.changed`, `balance.updated`, `level.progressed`.
- Endpoint `GET /api/events` — SSE-стрим для клиента.

### Web Push (`server/src/push`)
- Уведомление «Сделка закрыта» на устройства через Web Push (`web-push`), вызывается из
  `finalizeTradeClose` fire-and-forget — сбой рассылки не влияет на закрытие сделки.
- Всё состояние в kv-таблице `settings`, без миграций: `push_vapid_keys` (генерируются
  один раз при первом обращении; потерять их = потерять все подписки) и
  `push_subscriptions` (список `PushSubscription.toJSON()` устройств, дедуп по endpoint).
- Протухшие подписки (404/410 от push-сервиса) удаляются при отправке.
- Текст уведомления использует ту же логику исхода, что и статистика
  (`resolveTradeOutcome` + `roundStatsR`) — цифры в пуше и в приложении совпадают.

### Журнал разбора сделок (`server/src/journal`, `client/src/journal`)

Отдельный контур «Bablo.Дневник» (см. docs/PROJECT.md): пост-анализ закрытых сделок с
категориями, чек-листами и таблицей анализа. Правила изоляции:

- из основных данных — только ЧТЕНИЕ `trades` (+ общий `history/outcome.ts`, чтобы исход
  и фактический R совпадали с Историей до цифры); торговые пути, BingX, риск-движок и
  SSE не затрагиваются, основной код из журнала не импортирует ничего;
- всё состояние — в таблицах `journal_*` (свой файл схемы `journal/schema.ts`, подключён
  в drizzle.config рядом с основным);
- чистая логика без I/O — `journal/logic.ts` (валидация ответов чек-листа, восстановление
  стопа при входе, MFE→R, агрегаты таблицы), под тестами `logic.test.ts`; I/O —
  `repository.ts`; HTTP — `routes.ts`, регистрируется одной строкой в app.ts;
- «неразобранные» сделки не хранятся и не синхронизируются: это `closed trades LEFT JOIN
  journal_entries IS NULL` — новая закрытая сделка попадает в очередь разбора сама.

**Две PWA на одном origin.** `journal.html` — вторая точка входа Vite (rollupOptions.input)
со своим бандлом `src/journal/main.tsx` (BrowserRouter basename="/journal"). Манифесты
обеих PWA — статические файлы в `client/public/` (`manifest.webmanifest` — терминал,
`journal.webmanifest` — журнал, scope `/journal`): автогенерация манифеста в
vite-plugin-pwa выключена (`manifest: false`), потому что она вставляла бы один манифест
во все html. Service worker ОБЩИЙ (`src/sw.ts`): два NavigationRoute — журнальный
(allowlist `/^\/journal([/?]|$)/`) первым, у основного этот же паттерн в denylist.
Регексп учитывает query string: workbox матчит `pathname + search`, и `(\/|$)` отдавал
бы `/journal?x=1` терминалу. Серверный SPA-fallback (app.ts) по той же причине сравнивает
путь БЕЗ query: `/journal…` → `journal.html`, остальное → `index.html`.

**Рыночные данные и график.** `bingx/client.ts#getKlines` — публичный market-data
эндпоинт (`/openApi/swap/v3/quote/klines`, без подписи, как getLatestPrice), порядок
свечей нормализуется сортировкой. `journal/marketData.ts` — окна сбора по сделке
(5м: −1д/+6ч; 15м: −3д/+1д; 1ч: −12д/+3д — до входа везде ~288 свечей), идемпотентный
сбор (факт — journal_candle_syncs, свечи —
ON CONFLICT DO NOTHING), снапшот индикаторов (`journal/indicators.ts` — чистые EMA/RSI/
ATR/MACD/Bollinger/объём + MAE/MFE по свечам, под тестами) в journal_trade_metrics
(version = METRICS_VERSION). Точки сбора: fire-and-forget в finalizeTradeClose (сбой не
влияет на закрытие), backfillJournalMarketData на старте (последовательно, пауза 300мс),
ленивый добор в GET графика. `journal/structure.ts` — чистый price-action-модуль
(фрактальные свинги → кластеры-уровни; зоны накопления «окно ≥ 24 свечей в диапазоне
≤ 1.6×ATR» со слиянием; BOS — закрытие за последним подтверждённым свингом; поглощения —
тело перекрыло тело при противоположном направлении), под тестами structure.test.ts;
GET графика отдаёт structure для отрисовки, выжимка на входе — в metrics. Клиент —
TradeChart.tsx: canvas без библиотек (фон всегда белый — просьба пользователя), пан/зум/
pinch на pointer events, полноэкранный CSS-оверлей, бейджи цен уровней сделки на оси,
слой структуры тумблером, линии пользователя в координатах (время, цена) с сохранением
через PUT drawings.

**Палитра.** Цветовые токены Tailwind (`surface/card/line/ink/accent` + `positive/
negative/muted`) — CSS-переменные RGB-триплетами (`rgb(var(--x-rgb) / <alpha-value>)`,
чтобы работали alpha-модификаторы вида `bg-surface/95`): `:root` в index.css — прежний
айвори терминала, класс `theme-journal` на `<html>` журнала — палитра iOS. Иконки журнала
генерируются из `client/journal-icon-source.svg`: `magick -background none … -resize
512x512` → `sips -z 192` (галочка в исходнике нарисована полигонами с кружками на
концах — MSVG-рендер ImageMagick не рисует stroke-path). Apple-touch-иконка (180) —
из варианта с `rx="0"`: это полный квадрат без прозрачных углов, iOS скругляет сам,
а прозрачность в apple-touch-icon он заливает чёрным.

### Деплой (Railway)
- Один сервис из корня монорепо: собирает и клиент, и сервер (`npm run build`).
- **Watch Paths: НЕ задавать нигде** — ни в railway.json, ни в UI сервиса (там выставлено
  пусто; проверять при изменении настроек). Пусто = деплой на любой коммит в main.
  История граблей (21.08.2026): в UI стояло `/client/**` — чисто серверные коммиты Railway
  молча пропускал (`SKIPPED`), правки риск-движка не доезжали до прода. Попытка задать
  `watchPatterns: ["/**"]` в railway.json сделала хуже: файл перебивает UI, а паттерн
  `/**` их матчер не понимает (не матчит ничего) — пропускались уже ВСЕ коммиты.
- `releaseCommand` из railway.json Railway фактически не применяет (в манифесте
  `preDeployCommand: null`); миграции гарантируются на старте сервера (`runMigrations()`
  до `listen`, ошибка фатальна) — это и есть рабочий путь.

## Схема БД (основные таблицы)

```
settings        — ключ/значение: API-ключи (зашифрованы AES-256-GCM, ключ в ENV),
                  таймзона/время сброса, PIN-хэш, VAPID-ключи и push-подписки устройств
assets          — symbol, leverage, min_stop_pct и max_stop_pct (минимум и максимум расстояния до стопа, % — у каждого свои; максимум с 31.12.2026, миграция 0036), sort_order, is_active
risk_levels     — уровень, risk_usd, required_r (редактируемая лестница)
risk_state      — текущий уровень, накопленные R, активные блокировки (тип, until)
trades          — вся сделка: symbol, side, qty, leverage, entry_price, sl, tp, rr_preset,
                  tp_price_initial (цена тейка при входе; пишется один раз — карточка
                  показывает R/R по плану, даже если ночное правило подвинуло tp),
                  stats_outcome (ручной исход для статистики: tp/sl/be, null — авто),
                  stats_excluded (bool: сделка не учитывается в статистике — R, винрейт,
                  сетка, календарь, часы, журнал; деньги и риск-движок её видят),
                  trail_sl_applied_r (прогресс трейлинг-лестницы SL для тейков 1/1.9, 1/2, 1/3, 1/4),
                  risk_usd, opened_at, closed_at, close_reason, close_price,
                  result_r, result_pct, mfe_price, be_crossed (bool),
                  bingx_order_ids (jsonb), signals (jsonb)
daily_stats     — агрегат по дню: sum_r, trades_count, sl_count, tp_count,
                  strong_take_profit (для быстрых проверок дневных лимитов: 2 стопа /
                  2 тейка / тейк ≥2R / смешанный день «тейк + стоп»)
equity_snapshots — снимок депозита на календарный день (date, equity, balance), один в день,
                   лениво создаётся при загрузке дашборда (и перезаписывается кнопкой
                   «Обновить баланс» в админке) — якорь для "% к депозиту" и границ
                   месяца в /api/stats. equity включает нереализованный PnL открытых позиций,
                   balance — нет; с начислениями BingX сходится только balance, поэтому сверка
                   месяца идёт по нему (nullable: у снимков до 30.08.2026 его нет)
equity_adjustments — ручные пополнения/выводы (date, amount_usd: + пополнение, − вывод,
                   note) — заполняются в админке; учитываются при восстановлении баланса
                   прошлых месяцев "в обратную сторону" от последнего снимка эквити
                   (history/monthlyStats.ts), см. docs/PROJECT.md
level_withdrawals — выводы прибыли по уровням (docs/RISK_ENGINE.md, правило #12): level,
                   required_usd, created_at (требование появилось при переходе уровня) и
                   факт — withdrawn_usd, withdrawn_at, source (manual/bingx), external_id
                   (id вывода на бирже, уникален — один вывод не закрывает два требования),
                   equity_adjustment_id. Незакрытое требование = withdrawn_at IS NULL
hour_blocks     — ЗАМОРОЖЕННАЯ история правила «убыточные часы» (жило 12.09–01.10.2026):
                   когда и на какой статистике часы закрывались/открывались. Правило
                   удалено из кода 01.10.2026, таблица не читается и не пишется; активные
                   строки закрыты миграцией 0022. Данные оставлены как история решений
manual_trading_blocks — ручные блокировки торговли («История» → «Настройки», см.
                   docs/RISK_ENGINE.md, правило #10): kind 'hour' (час суток hour закрыт
                   каждый день до ends_at) или 'window' (разовое окно starts_at..ends_at).
                   Активна = ends_at > now; снять блокировку до ends_at нельзя — ни UI,
                   ни API такого пути не дают. Истёкшие строки остаются историей
journal_categories — категории разбора (журнал): name, sort_order, archived_at.
                   Архив вместо удаления, когда по категории уже есть разборы
journal_checklist_items — пункты чек-листа категории: label, answer_type
                   ('yes_no' | 'scale_0_10' | 'stars_0_5' | 'choice' | 'text' — фиксируется при
                   создании), options (jsonb, только у 'choice' — варианты тоже
                   фиксируются при создании), sort_order (drag-and-drop в конструкторе),
                   archived_at (архив, если на пункт уже отвечали)
journal_entries — разбор сделки: trade_id (UNIQUE — одна категория на сделку,
                   ON DELETE CASCADE от trades: «Очистить данные для нового аккаунта»
                   уносит и разборы), category_id (без каскада — категорию с разборами
                   БД удалить не даст, сервис архивирует)
journal_candles — кэш свечей BingX: (symbol, interval, open_time) UNIQUE, OHLCV.
                   Свечи закрытых периодов не меняются — кэш вечный, переиспользуется
                   между сделками одного символа
journal_candle_syncs — факт «окно свечей сделки собрано»: (trade_id, interval) UNIQUE,
                   границы окна и candles_fetched (0 — у биржи нет истории на период)
journal_trade_metrics — снапшот индикаторов/производных сделки (payload jsonb, version):
                   в UI не выводится, лежит для будущего анализа
journal_chart_drawings — линии пользователя на графике сделки: jsonb-массив
                   {id, t1, p1, t2, p2} в координатах (время ms, цена)
journal_answers — ответ на пункт: entry_id, item_id, значение в колонке своего типа
                   (value_bool / value_int / value_text — ровно одна не-null; типизированные
                   колонки вместо jsonb ради простых агрегатов), UNIQUE(entry_id, item_id)
```

## API (набросок контракта)

```
POST /api/auth/pin              — вход по PIN → сессионная кука
GET  /api/dashboard             — баланс, активы, активная сделка, внешние позиции BingX, уведомления дня (risk_state/блокировки — этап 3)
GET  /api/price/:symbol         — текущая цена символа (REST по действию, без поллинга)
POST /api/trades                — открыть { symbol, side, quantity, slPrice, assessment } → market + SL
                  + автоматический тейк (AUTO_TP_PRESET: шорт 2R, лонг 1R), best-effort:
                  при неудаче тейка сделка открыта, в ответе tpWarning
GET  /api/trades/active         — активная сделка + живые данные позиции (ликвидация, PnL)
POST /api/trades/:id/takeprofit — { tpPrice | rrPreset } → выставить TP
PATCH /api/trades/:id/tp-preset — { rrPreset: "1/1"|"1/1.9"|"1/2"|"1/3" } → ЗАМЕНИТЬ тейк открытой
                  сделки: старый лимитный ордер снимается, новый встаёт на тот же объём
                  (с учётом частичной фиксации). Кнопки в карточке сделки: сделка
                  открывается с автоматическим тейком (шорт 2R, лонг 1R), и это
                  единственный способ поменять цель. С openedAt + 15 минут сервер
                  возвращает 409 до замены ордера. Смена цели и перенос SL по ступеням
                  выполняются последовательно для сохранения обоих ID ордеров.
                  Смена цели сбрасывает trail_sl_applied_r и обновляет подписку на ступени.
PATCH /api/trades/:id/intuitive-outcome — { intuitiveOutcome: "tp"|"sl"|null } — отметка
                  «как закрылась бы» для сделок, закрытых не по своему SL/TP; только
                  заметка, статистику не меняет
POST /api/trades/:id/close      — закрыть вручную (этап 3+)
GET  /api/trades                — история (пагинация limit/offset), сначала новые;
                                  необязательный hour=0..23 — только сделки, ОТКРЫТЫЕ в
                                  этот локальный час (фильтр по клику на час в подсказке);
                                  необязательный intuitive=1 — только сделки с интуитивным
                                  вмешательством (закрытые не по своему тейку/стопу).
                                  Считается getLocalHour в JS, тем же вызовом, что и
                                  гистограмма в history/insights.ts — чтобы счётчик в
                                  подсказке и длина списка не разошлись. С hour ответ
                                  дополнен sumPositiveR/sumNegativeR — суммы R по всей
                                  выборке часа (сводка «+R / −R» над списком)
GET  /api/trades/month          — ?year&month: все сделки локального месяца (границы —
                                   localMonthUtcRange, как в группировке monthlyStats) +
                                   exchange: суммы начислений BingX user/income за месяц
                                   (комиссии/funding/переводы/PnL, history/incomeSummary.ts;
                                   best-effort, null при ошибке или пустой истории);
                                   детализация карточки месяца в «Статистике»
GET  /api/stats                 — { insights, monthly, tzOffsetMinutes, blockedHours }:
                                   винрейт по часам и моделям входа (history/insights.ts), месячная
                                   статистика (history/monthlyStats.ts), таймзона риск-плана
                                   (в ней сгруппированы часы и в ней же UI считает «сейчас»)
                                   и часы, закрытые вручную в настройках (замки в подсказке),
                                   см. docs/PROJECT.md
GET  /api/stats/calendar        — ?year&month → { year, month, todayKey, days: [{ dayKey, day,
                                   weekday, r, trades, dayOff, future }] }: календарь месяца
                                   по ТОРГОВЫМ дням — сумма R за день, число сделок и признак
                                   выходного (history/calendar.ts). Отдельным запросом, а не
                                   внутри /stats: открывается кнопкой «Календарь»
GET  /api/stats/equity-history  — [{ date, equity }] по всем снимкам equity_snapshots,
                                   по возрастанию даты — данные для графика роста депозита
GET  /api/events                — SSE (этап 4)
GET/POST/PATCH/DELETE /api/admin/* — ключи, активы, параметры риск-плана
GET  /api/withdrawals           — { pending, blockReason, totalWithdrawnUsd, history }:
                                   выводы прибыли по уровням
POST /api/withdrawals/confirm   — { id, amountUsd } — ручное подтверждение вывода (сумма
                                   сверяется до цента)
POST /api/withdrawals/check-bingx — разовая сверка с историей выводов BingX (эндпоинт
                                   КОШЕЛЬКА: у торгового ключа может не быть прав, тогда
                                   ошибка возвращается текстом и остаётся ручной путь)
POST /api/pause                 — добровольная пауза «поберечь депозит»: лок
                                   voluntary_pause в risk_locks на 2 часа или 15 минут при reason=regret
                                   (docs/RISK_ENGINE.md, правило #13)
POST /api/pause/day             — { kind: "valerian" | "walk" }: кнопки «Валерьянка» и
                                   «Гулять» на главном экране, лок valerian / walk в
                                   risk_locks до конца торгового дня (Валерьянка с 17:00 —
                                   до конца завтрашнего; правило #25)
POST /api/admin/refresh-balance — разовый запрос баланса у BingX по кнопке в админке:
                                   возвращает { date, equity, balance, snapshotUpdated } и
                                   ПЕРЕЗАПИСЫВАЕТ снимок эквити за сегодня (обычный снимок
                                   создаётся один раз за день и устаревает), затем эмитит
                                   refresh { reason: "balance.refreshed" }
GET/POST/DELETE /api/admin/equity-adjustments — пополнения/выводы (date, amountUsd, note)
POST /api/admin/reclassify-trades — пересверка "external"-сделок с BingX (см. выше)
POST /api/admin/trades/:id/stats-outcome — ручной исход сделки для статистики
                                   ('tp' | 'sl' | 'be' | null — авто); closeReason не меняет
GET  /api/trading-blocks        — ручные блокировки торговли: { tzOffsetMinutes, hours:
                                   [{id, hour, endsAt}], windows: [{id, startsAt, endsAt}] }
                                   (действующие и предстоящие; истёкшие не отдаются)
POST /api/trading-blocks/hours  — { hour, days } — закрыть час суток на срок (1–31 день)
POST /api/trading-blocks/windows — { date, from, to } (таймзона риск-плана) — запланировать
                                   окно, в котором торговля закрыта целиком. Эндпоинта
                                   удаления НЕТ намеренно: блокировку нельзя снять до
                                   истечения срока (см. RISK_ENGINE #10)
GET  /api/journal/overview      — журнал: счётчик неразобранных + категории с числами и
                                   сводкой (winRate — доля сделок с R > 0, sumR — сумма
                                   фактического R; оба через toTradeCard, как таблица)
GET  /api/journal/trades        — журнал: лента закрытых сделок (?filter=unsorted|all|<catId>,
                                   limit/offset); карточка считается сервером из trades
                                   (outcome/statsResultR — те же, что в Истории; стоп при
                                   входе восстановлен из riskUsd/qty, тейк — tp_price_initial)
GET  /api/journal/trades/:id    — журнал: деталь сделки + разбор с ответами
PUT  /api/journal/trades/:id/entry — сохранить разбор { categoryId, answers[] }; сервер
                                   требует ответ на КАЖДЫЙ активный пункт чек-листа
DELETE /api/journal/trades/:id/entry — вернуть сделку в неразобранные
GET/POST/PATCH/DELETE /api/journal/categories[...] и /api/journal/items/:id — конструктор
                                   (удаление с данными = архив; тип пункта не меняется)
GET  /api/journal/trades/:id/chart — свечи рабочей зоны (?interval=5m|15m|1h): кэш из
                                   journal_candles + ленивый добор с биржи; range окна,
                                   stepMs и линии пользователя
PUT  /api/journal/trades/:id/drawings — линии рабочей зоны целиком ({ drawings },
                                   validateDrawings: id + четыре конечных числа)
POST /api/journal/trades/:id/chart/extend — догрузка истории влево (pull-to-load):
                                   { interval } → окно расширяется на beforeMs интервала
                                   до потолка EXTEND_MAX_DEPTH_MS (computeExtendedFromMs
                                   под тестом); свечи — в тот же кэш, новый from_time — в
                                   journal_candle_syncs; ответ — полный график + added и
                                   exhausted (потолок или биржа отдала ноль)
PUT  /api/journal/categories/:id/items-order — порядок пунктов после drag-and-drop:
                                   { itemIds } — перестановка РОВНО всех активных пунктов
                                   (validateItemsReorder), sort_order = позиция
GET  /api/journal/analysis/:id  — таблица категории: columns (активные пункты + архивные
                                   с ответами, с options у 'choice') и rows; агрегаты
                                   «В плюсе/В минусе» считает клиент по отфильтрованным
                                   строкам (фильтры и сортировка таблицы — клиентские)
GET  /api/push/public-key       — публичный VAPID-ключ для подписки на push
POST /api/push/subscribe        — { subscription } — регистрация устройства
POST /api/push/unsubscribe      — { endpoint } — снятие подписки устройства
```

Контракт стабилен: клиент не знает про BingX напрямую, все специфичные детали — за прослойкой.

## PWA

- `manifest.webmanifest`: name, icons (180/192/512), `display: standalone`, theme-color.
- iOS-мета: `apple-mobile-web-app-capable`, `apple-touch-icon`.
- Service worker — собственный `client/src/sw.ts` (`strategies: "injectManifest"` в
  vite-plugin-pwa, 30.08.2026; раньше generateSW): то же кэширование статики (app shell,
  API не кэшируем — торговые данные всегда живые) плюс обработчики `push` /
  `notificationclick` для уведомлений о закрытии сделки. На iPhone push работает только
  из PWA с экрана «Домой» (iOS 16.4+).
- Звук о закрытии в открытом приложении — `client/src/lib/chime.ts` (Web Audio, два тона,
  без аудиофайла; AudioContext разблокируется первым касанием) по SSE `refresh
  { reason: "trade.closed" }`, слушает `components/TradeCloseChime.tsx` на уровне App.
- Нижняя таб-навигация (Дашборд · История) — под большой палец. Админка доступна только
  прямым переходом по `/admin`, в меню не выведена (см. `client/src/components/navTabs.tsx`).

## Безопасность

- API-ключи BingX только на сервере, в БД — зашифрованы (ключ шифрования в Railway ENV).
- Вход в PWA по PIN → httpOnly session cookie. Все `/api/*` кроме auth — под сессией.
- Rate limit на auth endpoint.
- Приложение однопользовательское и не привязывает данные к аккаунту (нет `accountId`). При
  смене BingX-ключей на другой аккаунт старые `trades`/`risk_state`/`daily_stats`/`risk_locks`
  не сбрасываются автоматически — админка даёт кнопку «Очистить данные для нового аккаунта»
  (`POST /api/admin/reset-account-data`), которая работает только при отсутствии активной
  сделки и не трогает позиции на бирже.

## Стратегия «без поллинга»

| Данные | Механизм |
|---|---|
| Цены активов | WS market stream → SSE (throttle ~1 сообщение/сек на клиента) |
| Статус ордеров/позиции | WS account stream (ACCOUNT_UPDATE / ORDER_TRADE_UPDATE) |
| Закрытие по SL/TP | ACCOUNT_UPDATE + одиночная REST-сверка деталей (событийно) |
| Баланс | ACCOUNT_UPDATE |
| Блокировки/таймеры | Считаются на сервере, отдаются событием + дедлайном; клиент рисует таймер локально |

## Разовые исключения для блокировок

Авторизованные GET /api/admin/locks и POST /api/admin/locks/dismiss с полем key.
Сервер сверяет ключ с активным набором и сам задаёт срок. Повторный или устаревший
запрос возвращает 409. Миграция 0031 добавляет журнал lock_exceptions с уникальным
ключом, причиной, временем записи и окончанием. Сброс аккаунта очищает журнал.
resolveLocks используется админкой, дашбордом и проверкой входа. SSE lock.dismissed
запускает GET /api/risk/snapshot независимо от загрузки данных биржи.

## Подготовка к торговле

Миграция 0032 создаёт единственный документ preparation (опубликованный JSON,
черновик, версия публикации, ревизия правок, ключ подтверждённого дня)
и preparation_images для JPEG. Сброс аккаунта очищает подтверждение, материалы
сохраняются как настройки. Типы описаны в shared/preparation.d.ts.

Миграция 0034 добавляет прежние общие блоки в конец days[3] отдельно для публикации
и черновика. Ссылки на JPEG и checked_day сохраняются. Ревизия меняется при переносе,
версия публикации — только при изменении опубликованных блоков. Для совместимости
с открытыми вкладками common остаётся пустым массивом. API отклоняет непустой common.

Маршруты доступны в авторизованной сессии, ответы private, no-store.
GET /api/preparation читает документ, PUT сохраняет черновик, публикует или
отменяет его с проверкой ревизии. POST /api/preparation/check проверяет день
и версию. Публикация и подтверждение вызывают SSE refresh. Статус включён
в снимок риска. POST /api/preparation/images принимает отдельный JPEG в base64,
GET /api/preparation/images/:id возвращает изображение. Клиент уменьшает большую
сторону до 3200 пикселей и перекодирует скриншоты по одному. При публикации
или отмене удаляются невостребованные файлы старше суток.

В режиме правки лениво загружается ProseMirror. Блок хранит обычный текст и
непересекающиеся диапазоны spans с индексами UTF-16 и именами стилей. Сервер
проверяет границы диапазонов и допустимые стили. Если spans отсутствует,
просмотр и редактор читают прежнюю разметку с маркерами. При изменении такого
блока он сохраняется в новом виде. Произвольный HTML в документе не используется.

## Ответы перед открытием позиции

`POST /api/trades` требует assessment. Старым клиентам потребуется обновить страницу.
Чистый модуль `server/src/risk/entryAssessment.ts` задаёт модели, три обязательные отметки и порог
допуска для сервера и формы. Миграция 0033 добавляет nullable JSONB
`trades.entry_assessment`. При создании сделки в него записываются day, model,
tpPercent, checks, riskUsd (плановый 1R), riskAccepted и outlook. У прежних и
импортированных сделок поле пустое. `POST /api/pause` с reason=regret создаёт
паузу на 15 минут и передаёт событие обновления через SSE.

## Условный вторник

Для календаря и проверки входа сервер читает итоги завершённых дней из daily_stats.
Вторник зависит от суммы R предыдущего понедельника. Ограничение tuesday_limit
вычисляется по времени последнего закрытия. Снимок риска передаёт disabledSymbols
для недоступных кнопок активов. Перед открытием позиции checkCanOpenTrade независимо
проверяет тот же список для текущего торгового дня.

## Винрейт стратегий

GET /api/stats возвращает insights.strategyOutcomes с полями model, tpCount и total.
Для закрытых сделок используется trades.entry_assessment.model. Источник названий
и порядка — entryModels из risk/entryAssessment.ts. Стартовые данные по часам
прибавляются только к hourlyOutcomes.
