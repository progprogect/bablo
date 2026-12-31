/**
 * Контракт нашего API (клиент не знает про BingX напрямую — docs/ARCHITECTURE.md).
 */
export type AuthStatus = {
  hasPin: boolean;
  authenticated: boolean;
};

export type Asset = {
  id: number;
  symbol: string;
  leverage: number;
  /** Минимум расстояния до стопа, % от входа; null — без ограничения снизу. */
  minStopPct: number | null;
  /** Максимум расстояния до стопа, % от входа; null — без ограничения сверху (с 31.12.2026). */
  maxStopPct: number | null;
  sortOrder: number;
  isActive: boolean;
};

export type BingXBalance = {
  asset: string;
  balance: string;
  equity: string;
  availableMargin: string;
  unrealizedProfit: string;
};

export type TradeSide = "long" | "short";

export type Trade = {
  id: number;
  symbol: string;
  side: TradeSide;
  status: "active" | "closed";
  quantity: string;
  leverage: number;
  entryPrice: string | null;
  slPrice: string | null;
  tpPrice: string | null;
  /**
   * Цена тейка, с которой вошли в сделку. Не меняется, даже когда ночное правило
   * переставляет tpPrice на 1/1 — по ней карточка показывает риск/прибыль по плану входа.
   */
  tpPriceInitial?: string | null;
  rrPreset: string | null;
  riskUsd: string | null;
  partialTpPrice: string | null;
  partialTpPercent: string | null;
  partialTpQuantity: string | null;
  partialTpFilledAt: string | null;
  partialTpFillPrice: string | null;
  nightTpAppliedAt?: string | null;
  /** Ручной оверрайд столбца R в статистике: null — авто; "none" — не учитывать; иначе "1/2"… */
  statsRrPreset?: string | null;
  /**
   * Ручной оверрайд исхода для статистики (админка): null — авто;
   * "tp" | "sl" | "be" — считать тейком / стопом / безубытком везде.
   */
  statsOutcome?: string | null;
  /**
   * Сделка не учитывается в статистике (просьба пользователя от 10.12.2026): R, винрейт,
   * сетка, календарь и часы её пропускают. Деньги и риск-план — нет.
   */
  statsExcluded?: boolean;
  openedAt: string;
  closedAt: string | null;
  closeReason: string | null;
  /**
   * «Как закрылась бы, если не трогать» — заметка для сделок с интуитивным вмешательством
   * (закрытых не по своему тейку/стопу): "tp" | "sl" | null. На статистику не влияет.
   */
  intuitiveOutcome?: "tp" | "sl" | null;
  /**
   * Фактический исход сделки, считает сервер (history/outcome.ts): стоп, уведённый
   * в прибыль ночным правилом, приходит как "tp" — это зафиксированная прибыль,
   * а не сработавший план защиты. Есть только у закрытых сделок из истории.
   */
  outcome?: "tp" | "sl" | "be" | "other";
  /**
   * Фактический R сделки — тот же, что идёт в статистику (с учётом ручного столбца R
   * из админки). Считает сервер, см. api/trades.ts. Есть только у закрытых сделок.
   */
  statsResultR?: number | null;
  /**
   * Реализованный PnL этой сделки ПО ДАННЫМ БИРЖИ (сумма записей REALIZED_PNL за её
   * интервал). Приходит только в детализации месяца; null — записей биржи нет.
   */
  exchangePnlUsd?: number | null;
  closePrice: string | null;
  resultR: string | null;
  resultPct: string | null;
  bingxOrderIds: Record<string, string | number> | null;
  mfePrice: string | null;
  beCrossed: boolean;
  signals: Record<string, unknown> | null;
};

export type ActiveTradeView = Trade & {
  liquidationPrice: number | null;
  unrealizedProfit: number | null;
  positionFlat: boolean;
};

/** Позиция на BingX, открытая не через приложение — без SL/TP/riskUsd, известных нам. */
export type ExternalPosition = {
  symbol: string;
  side: TradeSide;
  quantity: number;
  entryPrice: number;
  leverage: number;
  liquidationPrice: number | null;
  unrealizedProfit: number | null;
};

export type RiskLock = {
  type: string;
  reason: string;
  until: string;
  symbol?: string;
};

export type RiskSnapshot = {
  preparation: import("../../../shared/preparation").PreparationStatus | null;
  currentLevel: number;
  levelRiskUsd: number;
  accumulatedR: number;
  requiredR: number | null;
  dailySumR: number;
  hasActiveTrade: boolean;
  /** Глобальные блокировки — скрывают форму. */
  activeLocks: RiskLock[];
  /** Per-asset стопы дня — форма остаётся, вход в эти активы запрещён. */
  assetSlLocks: RiskLock[];
  disabledSymbols: string[];
  /** Максимальный R/R тейка: 2 после стопа (правило #11), null — без ограничения. */
  maxTpRatio: number | null;
  /** Незакрытые выводы прибыли по уровням (правило #12) — пока не пусто, торговля закрыта. */
  pendingWithdrawals?: PendingWithdrawal[];
  /**
   * Границы расстояния до стопа (правило от 18.10.2026). Необязательное поле: ответ
   * сервера, выкаченного до появления правила, его не содержит, и форма тогда просто не
   * проверяет расстояние.
   */
  stopDistance?: StopDistanceLimits;
};

/**
 * Границы расстояния «вход → SL». `null` — без ограничения с этой стороны. В снапшоте
 * риска `minPct` всегда null: минимум у каждого актива свой (`Asset.minStopPct`), его
 * подставляет Dashboard по выбранному активу перед передачей в форму.
 */
export type StopDistanceLimits = {
  enabled: boolean;
  minPct: number | null;
  maxPct: number | null;
};

/** Требование вывода прибыли за пройденный уровень. */
export type PendingWithdrawal = {
  id: number;
  level: number;
  requiredUsd: number;
};

/** Один вывод прибыли: требование + факт, когда он сделан. */
export type WithdrawalView = {
  id: number;
  level: number;
  requiredUsd: number;
  withdrawnUsd: number | null;
  withdrawnAt: string | null;
  /** "manual" — отметила в приложении, "bingx" — найдено в истории выводов биржи. */
  source: string | null;
};

export type WithdrawalsState = {
  pending: PendingWithdrawal[];
  blockReason: string | null;
  /** Сколько реальных денег уже снято с биржи. */
  totalWithdrawnUsd: number;
  history: WithdrawalView[];
};

/**
 * Уведомление сегодняшнего дня на главной (risk/dayNotices.ts): день недели с одним
 * стопом, открывающийся час. Текст приходит с сервера — там же, где живут сами правила.
 */
export type DayNotice = {
  id: string;
  tone: "warn" | "info";
  title: string;
  detail: string;
};

export type DashboardResponse = {
  balance: BingXBalance | null;
  balanceError: string | null;
  assets: Asset[];
  activeTrade: ActiveTradeView | null;
  externalPositions: ExternalPosition[];
  risk: RiskSnapshot;
  /** Необязательное поле: ответ сервера, выкаченного до появления уведомлений, его не содержит. */
  notices?: DayNotice[];
};

/** Сделка, восстановленная из журнала ордеров BingX (админка → импорт истории). */
export type ImportedTradeView = {
  symbol: string;
  side: "long" | "short";
  quantity: number;
  entryPrice: number;
  closePrice: number;
  slPrice: number | null;
  openedAt: string;
  closedAt: string;
  closeReason: "sl" | "tp" | "manual";
  riskUsd: number | null;
  resultR: number | null;
  resultPct: number | null;
  realizedPnlUsd: number;
  orderIds: { entry: string[]; exit: string[] };
  /** Уже есть в базе — импортирована не будет. */
  duplicate: boolean;
};

/** Стартовая статистика по часу: что было до этой базы (админка → восстановление). */
export type HourBaselineEntry = {
  hour: number;
  total: number;
  tpCount: number;
};

/** Строка сводки по часу открытия — те же цифры, что в живой гистограмме «Сделки». */
export type ImportHourStat = {
  hour: number;
  total: number;
  tpCount: number;
};

export type BingxImportResult = {
  from: string;
  to: string;
  symbols: string[];
  ordersFetched: number;
  trades: ImportedTradeView[];
  /** Сводка по часам открытия — первый шаг восстановления. */
  hourly: ImportHourStat[];
  /** Таймзона риск-плана, в которой разложены часы. */
  tzOffsetMinutes: number;
  skipped: { symbol: string; reason: string; orderIds: string[] }[];
  errors: { symbol: string; error: string }[];
  /** Сколько записано в базу; у предпросмотра всегда 0. */
  imported: number;
};

/** Текущее состояние лестницы риск-плана — правится вручную в админке. */
export type RiskStateView = {
  currentLevel: number;
  accumulatedR: number;
};

export type BingxKeyStatus = {
  configured: boolean;
};

export type OpenTradeResult = {
  trade: Trade;
  slWarning: string | null;
  /** Шорт открыт, но автоматический тейк 2R не встал — показываем шаг 2 как у лонга. */
  tpWarning?: string | null;
};

export type SetTakeProfitResult = {
  trade: Trade;
  partialTpWarning: string | null;
};

export type RiskLevel = {
  id: number;
  level: number;
  riskUsd: string;
  requiredR: string;
};

export type RiskSettings = {
  cooldownMinutes: number;
  dailyLossLimitR: number;
  dailyProfitLimitR: number;
  resetHour: number;
  tzOffsetMinutes: number;
  /** Проверка расстояния до стопа при входе: включена ли (правило от 18.10.2026). */
  stopDistanceCheckEnabled: boolean;
  /** Минимальный разрыв «вход → SL» в % от цены входа; null — без ограничения. */
  minStopDistancePct: number | null;
  /** Максимальный разрыв «вход → SL» в % от цены входа; null — без ограничения. */
  maxStopDistancePct: number | null;
};

/**
 * Ручные блокировки торговли («История» → «Настройки»): закрытые часы со сроком и
 * запланированные окна. Снять блокировку до истечения срока нельзя — эндпоинта удаления
 * нет, UI показывает только таймеры обратного отсчёта.
 */
export type TradingBlocks = {
  /** Таймзона риск-плана: в ней заданы часы и окна, в ней UI показывает время. */
  tzOffsetMinutes: number;
  /** `startsAt` — когда час закрыли; карточка настроек показывает обе даты, а не таймер. */
  hours: { id: number; hour: number; startsAt: string; endsAt: string }[];
  windows: { id: number; startsAt: string; endsAt: string }[];
};

export type PagedTrades = {
  trades: Trade[];
  total: number;
  /**
   * Сумма R по всей выборке (не по загруженной странице) — приходит только при фильтре
   * по часу: для полного списка её пришлось бы считать по всей истории на каждый запрос.
   */
  sumPositiveR?: number;
  sumNegativeR?: number;
};

export type TradeInsights = {
  strategyOutcomes: {
    model: import("../../../server/src/risk/entryAssessment").EntryAssessment["model"];
    tpCount: number;
    total: number;
  }[];
  /** Все часы открытия с хотя бы одной закрытой сделкой: доля тейков, по номеру часа ↑. */
  hourlyOutcomes: { hour: number; tpCount: number; total: number }[];
};

export type MonthlyRRPresetCount = { preset: string; count: number };

/**
 * День в календаре месяца (GET /api/stats/calendar, просьба пользователя от 03.12.2026).
 * День ТОРГОВЫЙ: ночная сделка принадлежит вчерашнему дню, как и в риск-плане.
 */
export type CalendarDay = {
  dayKey: string;
  /** Число месяца, 1–31. */
  day: number;
  /** День недели: 0 — вс, 1 — пн … 6 — сб. */
  weekday: number;
  /** Сумма R за день; null — закрытых сделок не было. */
  r: number | null;
  trades: number;
  /** Торговли не было по плану: выходной постоянный или за серию. */
  dayOff: boolean;
  future: boolean;
};

export type TradingCalendar = {
  year: number;
  month: number;
  /** Ключ сегодняшнего торгового дня — по нему подсвечивается «сегодня». */
  todayKey: string;
  days: CalendarDay[];
};

export type MonthlyStat = {
  year: number;
  month: number;
  totalTrades: number;
  tpCount: number;
  slCount: number;
  beCount: number;
  otherCount: number;
  winRate: number;
  /** Сделки с resultR > 0 — числитель винрейта. Optional: ответ сервера до 23.10.2026. */
  winCount?: number;
  sumR: number;
  sumPositiveR: number;
  sumNegativeR: number;
  resultPct: number | null;
  tradingDays: number;
  daysWithoutTrading: number;
  daysInMonth: number;
  byRRPreset: MonthlyRRPresetCount[];
  /** Депозит на начало месяца (факт, восстановлен от снимков эквити). Null — снимков ещё нет. */
  startEquity: number | null;
  /** Депозит на конец месяца; для текущего месяца — последний снимок (сейчас). */
  endEquity: number | null;
  /** false — значение восстановлено расчётом (приблизительное, показывается с «≈»). */
  startEquityExact: boolean;
  endEquityExact: boolean;
  /** Баланс без нереализованного PnL из точных снимков — база для сверки с биржей. */
  startBalance: number | null;
  endBalance: number | null;
  /** Ручные пополнения/выводы за месяц — из-за них конец ≠ начало + результат сделок. */
  adjustmentsUsd: number;
  /** Пополнения за месяц (положительное число) — в % месяца не учитываются. */
  depositsUsd?: number;
  /** Выведено на карту за месяц (положительное число) — в % месяца тоже не учитывается. */
  withdrawalsUsd?: number;
};

export type StatsResponse = {
  insights: TradeInsights;
  monthly: MonthlyStat[];
  /** Таймзона риск-плана: в ней сгруппированы часы insights и в ней же считается «сейчас». */
  tzOffsetMinutes: number;
  /** Часы, закрытые правилом убыточных часов; пусто, если правило выключено в админке. */
  blockedHours: number[];
};

/** Точка графика роста депозита — один снимок эквити за календарный день. */
export type EquitySnapshot = {
  date: string;
  equity: number;
};

/** Факт начислений BingX за месяц — сверка блока «Депозит» в детализации месяца. */
export type MonthExchangeSummary = {
  commissionUsd: number;
  fundingUsd: number;
  transfersUsd: number;
  realizedPnlUsd: number;
  otherUsd: number;
  recordCount: number;
  /** Сырая разбивка по incomeType биржи — чтобы расхождение можно было объяснить данными. */
  byType: { type: string; sumUsd: number; count: number }[];
  /** Границы полученных записей: уже месяца — история биржи неполная. */
  firstRecordAt: string | null;
  lastRecordAt: string | null;
  /** PnL записей, не привязавшихся ни к одной сделке — позиции, открытые мимо приложения. */
  unmatchedPnlUsd: number;
  unmatchedCount: number;
};
