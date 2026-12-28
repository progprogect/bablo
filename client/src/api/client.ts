import type { EntryAssessment } from "../../../server/src/risk/entryAssessment.js";
import type {
  ActiveTradeView,
  Asset,
  AuthStatus,
  BingxImportResult,
  BingxKeyStatus,
  HourBaselineEntry,
  DashboardResponse,
  BingXBalance,
  MonthExchangeSummary,
  OpenTradeResult,
  PagedTrades,
  RiskLevel,
  RiskSettings,
  RiskStateView,
  SetTakeProfitResult,
  StatsResponse,
  Trade,
  TradeSide,
  TradingBlocks,
  TradingCalendar,
  WithdrawalsState,
} from "./types";

// Транспорт вынесен в api/http.ts — он общий с журналом (journal/api.ts).
export { ApiError } from "./http";
import { request } from "./http";

// --- Аутентификация ---

export const getAuthStatus = () => request<AuthStatus>("/auth/status");

export const setupPin = (pin: string) =>
  request<{ authenticated: boolean }>("/auth/setup", {
    method: "POST",
    body: JSON.stringify({ pin }),
  });

export const loginPin = (pin: string) =>
  request<{ authenticated: boolean }>("/auth/pin", {
    method: "POST",
    body: JSON.stringify({ pin }),
  });

export const logout = () => request<{ authenticated: boolean }>("/auth/logout", { method: "POST" });

// --- Дашборд ---

export const getDashboard = () => request<DashboardResponse>("/dashboard");

// --- Админка: ключи BingX ---

export const getBingxKeyStatus = () => request<BingxKeyStatus>("/admin/bingx-key");

export const saveBingxKey = (apiKey: string, secretKey: string) =>
  request<{ configured: boolean; balance: BingXBalance }>("/admin/bingx-key", {
    method: "POST",
    body: JSON.stringify({ apiKey, secretKey }),
  });

/** Полный сброс истории сделок и прогресса риск-плана — перед подключением другого аккаунта. */
export const resetAccountData = () =>
  request<{ ok: boolean; tradesDeleted: number }>("/admin/reset-account-data", {
    method: "POST",
    body: JSON.stringify({}),
  });

export type ReclassifyTradeDetail = {
  tradeId: number;
  symbol: string;
  openedAt: string;
  fixed: boolean;
  fixedAs?: "sl" | "tp";
  orderIds: Record<string, string | number>;
  historyOrdersCount: number;
  historyError: string | null;
  slFoundInHistory: { orderId: string | number; status: string } | null;
  tpFoundInHistory: { orderId: string | number; status: string } | null;
  slStatusLookup: { status: string | null; error: string | null } | null;
  tpStatusLookup: { status: string | null; error: string | null } | null;
  historyOrders: unknown[];
};

/**
 * Повторная сверка сделок, закрытых как "external", с BingX — чинит closeReason/результат
 * там, где раньше не удалось точно определить SL/TP (баг в getOrderStatus, исправлен 16.07.2026).
 * details — диагностика по каждой сделке, на случай если фикс всё равно не сработал.
 */
export const reclassifyTrades = () =>
  request<{ ok: boolean; checked: number; fixed: number; details: ReclassifyTradeDetail[] }>(
    "/admin/reclassify-trades",
    { method: "POST", body: JSON.stringify({}) },
  );

/**
 * Пересчитать дневной агрегат и блокировки за текущий торговый день
 * (после фикса недоучёта R при partial, смены правил дня или ручной правки исхода).
 */
export const resyncDailyLimits = () =>
  request<{
    ok: boolean;
    dayKey: string;
    tradesCount: number;
    sumR: number;
    tradesFixed: number;
    lockTypes: string[];
  }>("/admin/resync-daily-limits", { method: "POST", body: JSON.stringify({}) });

/**
 * Разовый запрос баланса у BingX по кнопке в админке: показывает актуальные цифры и
 * перезаписывает снимок эквити на сегодня (от него считается статистика месяца).
 */
export const refreshBalanceRequest = () =>
  request<{
    date: string;
    equity: string;
    balance: string;
    snapshotUpdated: boolean;
  }>("/admin/refresh-balance", { method: "POST", body: JSON.stringify({}) });

/**
 * Добровольная пауза «поберечь депозит» — закрывает открытие сделок на 2 часа
 * (docs/RISK_ENGINE.md, правило #13).
 */
export const pauseTradingRequest = (reason?: "regret") =>
  request<{ type: string; reason: string; until: string }>("/pause", {
    method: "POST",
    body: JSON.stringify({ reason }),
  });

/** Кнопки главного экрана «Валерьянка» и «Гулять» (docs/RISK_ENGINE.md, правило #25). */
export type SelfDayOffKind = "valerian" | "walk";

/**
 * Закрыть себе торговлю: «Гулять» — на весь текущий торговый день, «Валерьянка» — так же,
 * а с 17:00 ещё и на весь завтрашний. Срок считает сервер; снять до срока нельзя.
 */
export const selfDayOffRequest = (kind: SelfDayOffKind) =>
  request<{ type: string; reason: string; until: string }>("/pause/day", {
    method: "POST",
    body: JSON.stringify({ kind }),
  });

// --- Выводы прибыли по уровням (docs/RISK_ENGINE.md, правило #12) ---

export const getWithdrawals = () => request<WithdrawalsState>("/withdrawals");

/** Ручное подтверждение вывода: сумма должна совпасть с требуемой до цента. */
export const confirmWithdrawalRequest = (id: number, amountUsd: number) =>
  request<WithdrawalsState>("/withdrawals/confirm", {
    method: "POST",
    body: JSON.stringify({ id, amountUsd }),
  });

/** Сделки без SL/TP (external/manual) — для ручной атрибуции в админке. */
export const getUnclassifiedTrades = () => request<Trade[]>("/admin/trades/unclassified");

export const setTradeCloseReasonRequest = (tradeId: number, closeReason: "sl" | "tp") =>
  request<Trade>(`/admin/trades/${tradeId}/close-reason`, {
    method: "POST",
    body: JSON.stringify({ closeReason }),
  });

export type TradeOutcome = "tp" | "sl" | "be" | "other";

export type StatsRrAdminTrade = Trade & {
  autoStatsRrPreset: string | null;
  effectiveStatsRrPreset: string | null;
  /** Исход по авто-правилу (без ручной правки). */
  autoOutcome: TradeOutcome;
  /** Исход, который сейчас идёт во всю статистику. */
  effectiveOutcome: TradeOutcome;
  /** R, который сейчас идёт в суммы статистики (с учётом ручного столбца R). */
  effectiveStatsResultR: number | null;
};

export const getStatsRrTrades = (limit: number, offset: number) =>
  request<{ trades: StatsRrAdminTrade[]; total: number }>(
    `/admin/trades/stats-rr?limit=${limit}&offset=${offset}`,
  );

/** null — авто; "none" — не в сетке; иначе пресет вроде "1/2". */
export const setTradeStatsRrPresetRequest = (tradeId: number, statsRrPreset: string | null) =>
  request<Trade>(`/admin/trades/${tradeId}/stats-rr-preset`, {
    method: "POST",
    body: JSON.stringify({ statsRrPreset }),
  });

/**
 * Ручной исход сделки для статистики: "tp" | "sl" | "be" или null — вернуть авто.
 * Влияет на месячную разбивку, сетку R, инсайты, дневные лимиты и подпись в истории;
 * причину закрытия с биржи (closeReason) не меняет.
 */
export const setTradeStatsOutcomeRequest = (tradeId: number, statsOutcome: string | null) =>
  request<Trade>(`/admin/trades/${tradeId}/stats-outcome`, {
    method: "POST",
    body: JSON.stringify({ statsOutcome }),
  });

/** Ручная итоговая сумма сделки в USDT — сервер пересчитает из неё resultR/resultPct. */
export const setTradeResultManualRequest = (tradeId: number, pnlUsd: number) =>
  request<Trade>(`/admin/trades/${tradeId}/result`, {
    method: "POST",
    body: JSON.stringify({ pnlUsd }),
  });

/** Пересчёт resultR: fill BingX / closePrice / SL (когда BingX отдал 0 при реальном убытке). */
/** Что нашла сверка с биржей при пересчёте — см. server RecalculateExchangeInfo. */
export type RecalculateExchangeInfo = {
  fills: number;
  coveredQty: number;
  quantity: number;
  pnlUsd: number;
  resultR: number;
  used: boolean;
  reason: string | null;
};

export type RecalculateTradeResultResponse = {
  trade: Trade;
  source: "bingx" | "stored" | "sl";
  beforeR: number | null;
  afterR: number | null;
  changed: boolean;
  exchange: RecalculateExchangeInfo | null;
};

export const recalculateTradeResultRequest = (tradeId: number) =>
  request<RecalculateTradeResultResponse>(`/admin/trades/${tradeId}/recalculate-result`, {
    method: "POST",
    body: JSON.stringify({}),
  });

// --- Админка: корректировки баланса (пополнения/выводы) ---

export type EquityAdjustment = {
  id: number;
  date: string;
  amountUsd: string;
  note: string | null;
  createdAt: string;
};

export const getEquityAdjustments = () => request<EquityAdjustment[]>("/admin/equity-adjustments");

export const createEquityAdjustmentRequest = (input: { date: string; amountUsd: number; note?: string }) =>
  request<EquityAdjustment>("/admin/equity-adjustments", { method: "POST", body: JSON.stringify(input) });

export const deleteEquityAdjustmentRequest = (id: number) =>
  request<void>(`/admin/equity-adjustments/${id}`, { method: "DELETE" });

// --- Админка: активы ---

export const getAssets = () => request<Asset[]>("/admin/assets");

export const createAssetRequest = (input: { symbol: string; leverage: number }) =>
  request<Asset>("/admin/assets", { method: "POST", body: JSON.stringify(input) });

export const updateAssetRequest = (id: number, patch: Partial<Omit<Asset, "id">>) =>
  request<Asset>(`/admin/assets/${id}`, { method: "PATCH", body: JSON.stringify(patch) });

export const deleteAssetRequest = (id: number) =>
  request<void>(`/admin/assets/${id}`, { method: "DELETE" });

// --- Сделки ---

export const getActiveTrade = () => request<ActiveTradeView | null>("/trades/active");

export const openTradeRequest = (input: {
  assessment: EntryAssessment;
  symbol: string;
  side: TradeSide;
  quantity: number;
  slPrice: number;
}) => request<OpenTradeResult>("/trades", { method: "POST", body: JSON.stringify(input) });

export const setTakeProfitRequest = (
  tradeId: number,
  input: { tpPrice?: number; rrPreset?: string; partialTpPrice?: number },
) =>
  request<SetTakeProfitResult>(`/trades/${tradeId}/takeprofit`, {
    method: "POST",
    body: JSON.stringify(input),
  });

export const closeTradeRequest = (tradeId: number) =>
  request<Trade>(`/trades/${tradeId}/close`, { method: "POST" });

// --- История и статистика ---

/** `hour` — фильтр по часу ОТКРЫТИЯ сделки (клик по часу в подсказке), 0–23 или null. */
export const getTradeHistory = (
  limit: number,
  offset: number,
  hour: number | null = null,
  /** true — только сделки с интуитивным вмешательством (закрытые не по тейку/стопу). */
  intuitive = false,
) =>
  request<PagedTrades>(
    `/trades?limit=${limit}&offset=${offset}${hour !== null ? `&hour=${hour}` : ""}${intuitive ? "&intuitive=1" : ""}`,
  );

/** Отметка «как закрылась бы сделка» для интуитивных сделок. null — снять отметку. */
export const setIntuitiveOutcomeRequest = (tradeId: number, outcome: "tp" | "sl" | null) =>
  request<Trade>(`/trades/${tradeId}/intuitive-outcome`, {
    method: "PATCH",
    body: JSON.stringify({ intuitiveOutcome: outcome }),
  });

export const getStats = () => request<StatsResponse>("/stats");

// --- Дерево роста (Этап 6) ---

export const getRiskTreeLevels = () => request<RiskLevel[]>("/risk/levels");

// --- Цена ---

export type PriceQuote = {
  symbol: string;
  price: number;
  minQuantity: number | null;
  minNotionalUsdt: number | null;
};

export const getPrice = (symbol: string) => request<PriceQuote>(`/price/${encodeURIComponent(symbol)}`);

// --- Админка: риск-план ---

export const getRiskLevels = () => request<RiskLevel[]>("/admin/risk-levels");

/** Стартовая статистика по часам: чтение и полная замена (админка). */
export const getHourBaseline = () =>
  request<{ entries: HourBaselineEntry[] }>("/admin/hour-baseline");

/** Текст в формате «11 - 16/32», по строке на час; сервер разбирает его сам. */
export const saveHourBaselineRequest = (text: string) =>
  request<{ entries: HourBaselineEntry[] }>("/admin/hour-baseline", {
    method: "PUT",
    body: JSON.stringify({ text }),
  });

/**
 * Восстановление истории сделок из журнала BingX. `dryRun: true` только показывает,
 * что нашлось, и ничего не пишет — им и открывается диалог в админке.
 */
export const importBingxHistory = (days: number, dryRun: boolean) =>
  request<BingxImportResult>("/admin/import-bingx", {
    method: "POST",
    body: JSON.stringify({ days, dryRun }),
  });

/** Текущий уровень и накопленный R — чтение и ручная установка (админка). */
export const getRiskStateAdmin = () => request<RiskStateView>("/admin/risk-state");

export const setRiskStateRequest = (state: RiskStateView) =>
  request<RiskStateView>("/admin/risk-state", { method: "PUT", body: JSON.stringify(state) });

export const updateRiskLevelRequest = (level: number, patch: { riskUsd?: number; requiredR?: number }) =>
  request<RiskLevel>(`/admin/risk-levels/${level}`, { method: "PATCH", body: JSON.stringify(patch) });

export const getRiskSettings = () => request<RiskSettings>("/admin/risk-settings");

export const updateRiskSettingsRequest = (patch: Partial<RiskSettings>) =>
  request<RiskSettings>("/admin/risk-settings", { method: "PUT", body: JSON.stringify(patch) });

// --- Ручные блокировки торговли («История» → «Настройки») ---
// Эндпоинта удаления нет намеренно: поставленную блокировку нельзя снять до истечения срока.

export const getTradingBlocks = () => request<TradingBlocks>("/trading-blocks");

export const blockHourRequest = (hour: number, days: number) =>
  request<TradingBlocks>("/trading-blocks/hours", {
    method: "POST",
    body: JSON.stringify({ hour, days }),
  });

export const scheduleWindowRequest = (date: string, from: string, to: string) =>
  request<TradingBlocks>("/trading-blocks/windows", {
    method: "POST",
    body: JSON.stringify({ date, from, to }),
  });

// --- Уведомления (Web Push) ---

export const getPushPublicKey = () => request<{ publicKey: string }>("/push/public-key");

export const subscribePushRequest = (subscription: PushSubscriptionJSON) =>
  request<void>("/push/subscribe", { method: "POST", body: JSON.stringify({ subscription }) });

export const unsubscribePushRequest = (endpoint: string) =>
  request<void>("/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) });

/**
 * Быстрая смена цели открытой сделки на 1R / 2R / 3R — кнопки в карточке активной сделки.
 * Старый тейк на бирже снимается, новый встаёт на тот же объём.
 */
export const changeTpPresetRequest = (tradeId: number, rrPreset: string) =>
  request<{ trade: ActiveTradeView; warning: string | null }>(`/trades/${tradeId}/tp-preset`, {
    method: "PATCH",
    body: JSON.stringify({ rrPreset }),
  });

/** Календарь месяца: R по дням и выходные (экран «Статистика» → кнопка «Календарь»). */
export const getTradingCalendar = (year: number, month: number) =>
  request<TradingCalendar>(`/stats/calendar?year=${year}&month=${month}`);

export const getMonthTrades = (year: number, month: number) =>
  request<{ trades: Trade[]; exchange: MonthExchangeSummary | null }>(
    `/trades/month?year=${year}&month=${month}`,
  );

export type AdminLocks = {
  tzOffsetMinutes: number;
  items: { key: string; dismissible?: boolean; reason: string; symbol?: string; until: string; expires: string }[];
};

export const getAdminLocks = () => request<AdminLocks>("/admin/locks", { cache: "no-store" });
export const dismissAdminLock = (key: string) =>
  request<{ ok: true }>("/admin/locks/dismiss", { method: "POST", body: JSON.stringify({ key }) });

export const getRiskSnapshot = () =>
  request<DashboardResponse["risk"]>("/risk/snapshot", { cache: "no-store" });
