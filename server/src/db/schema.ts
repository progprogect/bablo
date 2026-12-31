import type { EntryAssessment } from "../risk/entryAssessment.js";
import type { Guide } from "../../../shared/preparation.js";
import {
  boolean,
  date,
  doublePrecision,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/** Key/value конфигурация: BingX-ключи (зашифрованы), PIN-хэш, таймзона сброса дня и т.д. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Торгуемые активы, отображаемые табами на дашборде. */
export const assets = pgTable("assets", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull().unique(),
  leverage: integer("leverage").notNull(),
  /**
   * Минимальное расстояние до стопа в % от цены входа — у каждого актива своё (запрос
   * пользователя от 14.11.2026; до этого минимум был один на всех в risk-settings).
   * null — у актива нет ограничения снизу.
   */
  minStopPct: doublePrecision("min_stop_pct"),
  /**
   * Максимальное расстояние до стопа в % от цены входа — тоже своё у каждого актива
   * (просьба пользователя от 31.12.2026; до этого максимум был один на всех в
   * risk-settings, миграция 0036 перенесла его значение в каждый актив). null — без
   * ограничения сверху.
   */
  maxStopPct: doublePrecision("max_stop_pct"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

/** Редактируемая лестница уровней риска (см. docs/RISK_ENGINE.md). */
export const riskLevels = pgTable("risk_levels", {
  id: serial("id").primaryKey(),
  level: integer("level").notNull().unique(),
  riskUsd: numeric("risk_usd", { precision: 10, scale: 2 }).notNull(),
  requiredR: numeric("required_r", { precision: 10, scale: 2 }).notNull(),
});

/** Текущее состояние прогресса риск-плана (singleton — одна строка). */
export const riskState = pgTable("risk_state", {
  id: serial("id").primaryKey(),
  currentLevel: integer("current_level").notNull().default(1),
  accumulatedR: numeric("accumulated_r", { precision: 10, scale: 4 }).notNull().default("0"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Активные блокировки открытия сделки (кулдаун, дневные лимиты, per-asset стоп дня). */
export const riskLocks = pgTable("risk_locks", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(),
  reason: text("reason").notNull(),
  until: timestamp("until", { withTimezone: true }).notNull(),
  /** Для asset_sl_today — символ (TIA-USDT); у глобальных локов null. */
  symbol: text("symbol"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Журнал разовых исключений. Исходные ограничения остаются на месте. */
export const lockExceptions = pgTable("lock_exceptions", {
  key: text("key").primaryKey(),
  reason: text("reason").notNull(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Сделки: от открытия до расширенного трекинга для статистики. */
export const trades = pgTable("trades", {
  id: serial("id").primaryKey(),
  symbol: text("symbol").notNull(),
  side: text("side").notNull(), // 'long' | 'short'
  status: text("status").notNull().default("active"), // 'active' | 'closed'
  quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
  leverage: integer("leverage").notNull(),
  entryPrice: numeric("entry_price", { precision: 20, scale: 8 }),
  slPrice: numeric("sl_price", { precision: 20, scale: 8 }),
  tpPrice: numeric("tp_price", { precision: 20, scale: 8 }),
  /**
   * Цена тейка, заданная ПРИ ВХОДЕ — пишется один раз вместе с tpPrice и больше не
   * меняется (ночное правило 1/1 переписывает tpPrice, но не её). Нужна, чтобы карточка
   * активной сделки показывала риск/прибыль по исходному плану, а не по подвинутым
   * ордерам (просьба пользователя от 18.09.2026).
   */
  tpPriceInitial: numeric("tp_price_initial", { precision: 20, scale: 8 }),
  rrPreset: text("rr_preset"),
  riskUsd: numeric("risk_usd", { precision: 10, scale: 2 }),
  // Частичная фиксация: опциональный доп. TP на часть объёма (см. docs/PROJECT.md).
  // Не заменяет основной tpPrice — основной ордер выставляется на остаток объёма.
  partialTpPrice: numeric("partial_tp_price", { precision: 20, scale: 8 }),
  partialTpPercent: numeric("partial_tp_percent", { precision: 5, scale: 2 }),
  partialTpQuantity: numeric("partial_tp_quantity", { precision: 20, scale: 8 }),
  partialTpFilledAt: timestamp("partial_tp_filled_at", { withTimezone: true }),
  partialTpFillPrice: numeric("partial_tp_fill_price", { precision: 20, scale: 8 }),
  /**
   * Когда сервер поджал TP до 1/1 на ночь (дневная сделка активна после 00:00 МСК) —
   * идемпотентность: повторно не трогаем.
   */
  nightTpAppliedAt: timestamp("night_tp_applied_at", { withTimezone: true }),
  /**
   * Последний применённый уровень трейлинг-лестницы SL для полных тейков 1/2, 1/3 и 1/4
   * (trades/trailingSl.ts): triggerR достигнутого уровня (2, 2.5, 3, 3.5). Null — лестница
   * ещё не срабатывала. Нужен для идемпотентности: каждый уровень двигает стоп один раз,
   * в том числе после рестарта сервера.
   */
  trailSlAppliedR: numeric("trail_sl_applied_r", { precision: 10, scale: 4 }),
  /**
   * Ручная корректировка столбца R в месячной статистике (админка).
   * null — авто (partial / тейк, в т.ч. ночной 1/1); "none" — не учитывать в сетке;
   * иначе пресет из RR_PRESETS ("1/2"…). На список сделок в Истории не влияет.
   */
  statsRrPreset: text("stats_rr_preset"),
  /**
   * Ручная корректировка ИСХОДА сделки для статистики (админка).
   * null — авто (см. history/outcome.ts); "tp" | "sl" | "be" — считать тейком / стопом /
   * безубытком во всех местах: месячная разбивка, инсайты, дневные лимиты, подпись
   * в истории. Причину закрытия с биржи (closeReason) не затирает — это отдельный
   * слой поверх факта, поэтому пересчёт результата и сверки продолжают видеть правду.
   */
  statsOutcome: text("stats_outcome"),
  /**
   * Сделка не учитывается в статистике (просьба пользователя от 10.12.2026, миграция
   * 0030_stats_excluded.sql): R, винрейт, сетка R/R, календарь, часы открытия и журнал её
   * пропускают, а карточка в Истории вместо «R/R · исход» пишет «не учитывается». Деньги
   * (USDT, депозит, % месяца) и риск-движок — прогресс уровня, правила дня, серии — видят
   * её как обычно: это реальная сделка на счёте, исключена только из статистики.
   */
  statsExcluded: boolean("stats_excluded").notNull().default(false),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closeReason: text("close_reason"), // 'sl' | 'tp' | 'manual' | 'external' (закрыта на бирже, обнаружено постфактум)
  /**
   * «Как закрылась бы сделка, если её не трогать» — заметка пользователя для сделок с
   * интуитивным вмешательством (closeReason manual/external): 'tp' | 'sl' | null.
   * Только отметка (решение пользователя от 22.11.2026): статистику, винрейт часов и
   * правила риск-движка не меняет.
   */
  intuitiveOutcome: text("intuitive_outcome"),
  closePrice: numeric("close_price", { precision: 20, scale: 8 }),
  resultR: numeric("result_r", { precision: 10, scale: 4 }),
  resultPct: numeric("result_pct", { precision: 10, scale: 4 }),
  mfePrice: numeric("mfe_price", { precision: 20, scale: 8 }),
  beCrossed: boolean("be_crossed").notNull().default(false),
  entryAssessment: jsonb("entry_assessment").$type<EntryAssessment>(),
  bingxOrderIds: jsonb("bingx_order_ids"),
  signals: jsonb("signals"),
});

/**
 * Стартовая статистика по часам (02.11.2026): сколько сделок и сколько из них тейком
 * было в каждый час ДО того, как завелась эта база. Складывается с реальными сделками
 * только в гистограмме «Тейки по часам открытия» (history/insights.ts).
 *
 * Отдельная таблица, а не выдуманные сделки в trades: синтетические записи исказили бы
 * месячную статистику, суммы R, прогресс уровней и список сделок.
 */
export const hourBaseline = pgTable("hour_baseline", {
  /** Час суток 0–23 в таймзоне риск-плана. */
  hour: integer("hour").primaryKey(),
  total: integer("total").notNull(),
  tpCount: integer("tp_count").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Дневные агрегаты для быстрой проверки лимитов риск-плана без пересчёта истории. */
export const dailyStats = pgTable("daily_stats", {
  date: date("date").primaryKey(),
  sumR: numeric("sum_r", { precision: 10, scale: 4 }).notNull().default("0"),
  tradesCount: integer("trades_count").notNull().default(0),
  /** Кол-во сделок дня, закрытых по стопу — 2 и больше блокируют торговлю до конца дня. */
  slCount: integer("sl_count").notNull().default(0),
  /** Кол-во сделок дня, закрытых по тейку — 2 и больше блокируют торговлю до конца дня. */
  tpCount: integer("tp_count").notNull().default(0),
  /**
   * За день закрыт тейк ≥ 2R (пресет 1:2+). Закрывает день отдельно от суммы R: один
   * такой тейк — уже достаточный результат (правило #6). До 02.10.2026 флаг назывался
   * strong_recovery_after_sl и требовал стопа ДО тейка; этот частный случай теперь и так
   * закрывает день правилом #15 («есть и тейк, и стоп»), которое считается по счётчикам.
   */
  strongTakeProfit: boolean("strong_take_profit").notNull().default(false),
});

/**
 * Снимок эквити на календарный день (локальная таймзона, docs/RISK_ENGINE.md). Один
 * снимок в день, лениво создаётся при первой загрузке дашборда за день (best-effort,
 * без поллинга). Используется как база для "% к депозиту" в месячной статистике —
 * истории баланса до появления этой таблицы не существует, поэтому для месяцев без
 * снимков % не считается (см. history/monthlyStats.ts).
 */
export const equitySnapshots = pgTable("equity_snapshots", {
  date: date("date").primaryKey(),
  equity: numeric("equity", { precision: 20, scale: 8 }).notNull(),
  /**
   * Баланс БЕЗ нереализованного PnL открытых позиций (equity его включает). Именно с ним
   * сходятся начисления BingX (user/income), поэтому сверка месяца считается по balance,
   * а «депозит» показывается по equity. Nullable: у снимков до 30.08.2026 его нет.
   */
  balance: numeric("balance", { precision: 20, scale: 8 }),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Ручные пополнения/выводы средств на BingX-аккаунте — не связаны с результатом торговли,
 * поэтому не отражены в trades.resultR. Нужны, чтобы корректно восстанавливать баланс на
 * начало прошлых месяцев "в обратную сторону" от последнего известного снимка эквити
 * (см. history/monthlyStats.ts): equity(месяц назад) = текущий эквити − PnL сделок за
 * период − сумма пополнений/выводов за тот же период (знак amountUsd: + пополнение,
 * − вывод).
 */
export const equityAdjustments = pgTable("equity_adjustments", {
  id: serial("id").primaryKey(),
  date: date("date").notNull(),
  amountUsd: numeric("amount_usd", { precision: 20, scale: 8 }).notNull(),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * ЗАМОРОЖЕННАЯ история правила «убыточные часы» (жило 12.09–01.10.2026). Само правило —
 * авто-блокировка по эталону с гистерезисом и ручная блокировка с проверкой винрейта —
 * удалено из кода 01.10.2026 по запросу пользователя: блокировки стали полностью ручными
 * и живут в manual_trading_blocks (см. ниже). Таблица не читается и не пишется — осталась
 * только как история решений (когда и на какой статистике часы закрывались); активные
 * строки закрыты миграцией 0022_manual_trading_blocks.sql.
 */
export const hourBlocks = pgTable("hour_blocks", {
  id: serial("id").primaryKey(),
  /** Локальный час риск-плана (0–23), в котором запрещено открывать сделки. */
  hour: integer("hour").notNull(),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
  /** null — блокировка активна. */
  unblockedAt: timestamp("unblocked_at", { withTimezone: true }),
  tradesAtBlock: integer("trades_at_block").notNull(),
  tpAtBlock: integer("tp_at_block").notNull(),
  referenceAtBlock: integer("reference_at_block").notNull(),
  referenceAtUnblock: integer("reference_at_unblock"),
  /**
   * Откуда взялась блокировка: "auto" — расчёт правила, "manual" — решение пользователя.
   * Разница в том, КАК она снимается: авто — гистерезисом «эталон ×1.5», ручная — разовой
   * проверкой месячного винрейта (поля ниже). Пересборка авто-правила ручные не трогает.
   */
  source: text("source").notNull().default("auto"),
  /** Месяц-база сравнения, "YYYY-MM". Только у ручных блокировок. */
  reviewBaselineMonth: text("review_baseline_month"),
  /** С какого месяца ("YYYY-MM") искать завершённый месяц для проверки. */
  reviewFromMonth: text("review_from_month"),
  /**
   * Проверка выполнена и признала гипотезу верной — час остаётся закрытым бессрочно.
   * Проверка разовая: повторно она не запускается (решение от 22.09.2026).
   */
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
});

/**
 * Ручные блокировки торговли (запрос пользователя от 01.10.2026, «История» → «Настройки»).
 * Два вида, различаются полем kind:
 *
 * - "hour" — час суток (hour, 0–23 в таймзоне риск-плана) закрыт на срок: каждый день,
 *   пока не наступит endsAt, в этот час открывать сделки нельзя. startsAt — момент
 *   постановки, в логике не участвует (нужен для истории).
 * - "window" — разовое окно: торговля закрыта целиком с startsAt до endsAt (строится из
 *   даты и времени «с … до» в таймзоне риск-плана). hour = null.
 *
 * Снять блокировку до endsAt нельзя — ни UI, ни API такого пути не дают, в этом смысл
 * механизма (дисциплина: решение принято заранее, в моменте его не пересмотреть).
 * Срок истёк — строка сама перестаёт действовать (активна = endsAt > now), записи
 * остаются историей.
 */
export const manualTradingBlocks = pgTable("manual_trading_blocks", {
  id: serial("id").primaryKey(),
  /** "hour" | "window" */
  kind: text("kind").notNull(),
  /** Локальный час риск-плана 0–23; только у kind = "hour". */
  hour: integer("hour"),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Выводы прибыли по уровням (правило пользователя от 18.09.2026, см. docs/RISK_ENGINE.md).
 * Одна строка — одно ТРЕБОВАНИЕ вывода, появившееся при прохождении уровня, и оно же —
 * факт вывода, когда он сделан: так история «сколько реальных денег снято с биржи» и
 * список «что ещё нужно вывести» не расходятся между собой.
 *
 * Требование считается закрытым, когда заполнен withdrawnAt. Пока есть незакрытые —
 * открытие сделок заблокировано.
 */
export const levelWithdrawals = pgTable("level_withdrawals", {
  id: serial("id").primaryKey(),
  /** Уровень, который был ПРОЙДЕН (его 1R и есть сумма вывода). */
  level: integer("level").notNull(),
  requiredUsd: numeric("required_usd", { precision: 20, scale: 8 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Факт: сколько реально выведено. null — вывод ещё не сделан. */
  withdrawnUsd: numeric("withdrawn_usd", { precision: 20, scale: 8 }),
  withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  /** "manual" — отметила в приложении, "bingx" — найдено в истории выводов биржи. */
  source: text("source"),
  /** Идентификатор вывода на BingX — чтобы один вывод не закрыл два требования. */
  externalId: text("external_id"),
  /** Ссылка на корректировку баланса: вывод уменьшает депозит, и месячные % это учитывают. */
  equityAdjustmentId: integer("equity_adjustment_id"),
});

export const preparation = pgTable("preparation", {
  id: integer("id").primaryKey(),
  guide: jsonb("guide").$type<Guide>().notNull(),
  draft: jsonb("draft").$type<Guide>(),
  version: integer("version").notNull().default(0),
  revision: integer("revision").notNull().default(0),
  checkedDay: text("checked_day"),
});

export const preparationImages = pgTable("preparation_images", {
  id: text("id").primaryKey(),
  jpeg: text("jpeg").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
