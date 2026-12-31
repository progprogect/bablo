import { dayOffWeekdayName, isSundayOff, isTuesdayOff, scheduleCheckDays, weekdayOfDayKey } from "../risk/limits.js";
import { computeStreakDayOffKeys, type OutcomeDay } from "../risk/streakDaysOff.js";
import { parseRRRatio } from "../trades/math.js";
import { getTradingDayKey } from "../risk/tradingDay.js";
import {
  isIntuitiveMarkApplied,
  resolveStatsResultR,
  resolveTradeOutcome,
  roundStatsR,
  type TradeOutcome,
} from "./outcome.js";

/**
 * Календарь месяца (просьба пользователя от 03.12.2026): по дню — сколько R принёс день,
 * зелёным плюс, красным минус, серым выходной. Нужен как общий вид месяца, которого не
 * давали ни карточки месяцев, ни список сделок.
 *
 * День здесь ТОРГОВЫЙ (сброс в 07:00), а не календарный: сделка, закрытая в 02:00 ночи,
 * принадлежит вчерашнему дню — так же, как её видят дневные лимиты и карточки истории.
 * Иначе календарь расходился бы с риск-планом ровно в те ночи, когда это важнее всего.
 *
 * Здесь только чистые функции: сделки и настройки приходят параметром.
 */

export type CalendarTradeInput = {
  closedAt: Date | string | null;
  closeReason: string | null;
  entryPrice: number | null;
  slPrice: number | null;
  side: string;
  resultR: number | null;
  /** Ручной столбец R из админки — главнее факта, см. history/outcome.ts. */
  statsRrPreset?: string | null;
  /** Ручной оверрайд исхода из админки. */
  statsOutcome?: string | null;
  /** Отметка «как закрылась бы» у интуитивных сделок. */
  intuitiveOutcome?: string | null;
  /**
   * Сделка не учитывается в статистике (trades.stats_excluded): в сумму R и число сделок
   * дня не идёт. В сериях #20/#21 остаётся — правила её видят, и выходные в календаре
   * должны совпадать с теми, что назначил риск-движок.
   */
  statsExcluded?: boolean;
};

export type CalendarDay = {
  /** Ключ торгового дня, YYYY-MM-DD. */
  dayKey: string;
  /** Число месяца, 1–31. */
  day: number;
  /** День недели как у Date#getUTCDay: 0 — вс, 1 — пн … 6 — сб. */
  weekday: number;
  /** Сумма статистического R за день; null — закрытых сделок не было. */
  r: number | null;
  /** Сколько сделок закрыто в этот торговый день (без исключённых из статистики). */
  trades: number;
  /** Торговли не было по плану: постоянный выходной или выходной за серию. */
  dayOff: boolean;
  /** День ещё не наступил — в нём нечего показывать, кроме выходного. */
  future: boolean;
};

/** Строка закрытой сделки из БД: numeric приходит строками. */
export type ClosedTradeRowForCalendar = {
  closedAt: Date | null;
  closeReason: string | null;
  entryPrice: string | null;
  slPrice: string | null;
  side: string;
  resultR: string | null;
  statsRrPreset: string | null;
  statsOutcome: string | null;
  intuitiveOutcome: string | null;
  statsExcluded?: boolean;
};

/** Приведение строки БД ко входу календаря — один разбор numeric, одна трактовка. */
export function toCalendarTradeInput(row: ClosedTradeRowForCalendar): CalendarTradeInput {
  return {
    closedAt: row.closedAt,
    closeReason: row.closeReason,
    entryPrice: row.entryPrice !== null ? Number(row.entryPrice) : null,
    slPrice: row.slPrice !== null ? Number(row.slPrice) : null,
    side: row.side,
    resultR: row.resultR !== null ? Number(row.resultR) : null,
    statsRrPreset: row.statsRrPreset,
    statsOutcome: row.statsOutcome,
    intuitiveOutcome: row.intuitiveOutcome,
    statsExcluded: row.statsExcluded === true,
  };
}

/** «2026-12-03» из года, месяца (1–12) и числа. */
function toDayKey(year: number, month: number, day: number): string {
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

/** Сколько дней в месяце (месяц 1–12). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

type DayAggregate = { sumR: number; trades: number; outcomes: { closedAtMs: number; outcome: TradeOutcome }[] };

/**
 * Сделки по торговым дням: сумма R для календаря и исходы для правил-серий.
 *
 * Исход для СЕРИЙ (#20/#21) считается без отметки «как закрылась бы» — ровно так же, как
 * его видит риск-движок (risk/service.ts → outcomeOfTrade). Интуитивное закрытие сохраняет
 * факт сделки. Одна отметка «как закрылась бы» без явного R даёт 0R.
 */
function aggregateByTradingDay(
  trades: CalendarTradeInput[],
  settings: { resetHour: number; tzOffsetMinutes: number },
): Map<string, DayAggregate> {
  const byDay = new Map<string, DayAggregate>();
  for (const trade of trades) {
    if (!trade.closedAt) continue;
    const closedAt = new Date(trade.closedAt);
    const closedAtMs = closedAt.getTime();
    if (!Number.isFinite(closedAtMs)) continue;

    const dayKey = getTradingDayKey(closedAt, settings.resetHour, settings.tzOffsetMinutes);
    const bucket = byDay.get(dayKey) ?? { sumR: 0, trades: 0, outcomes: [] };

    if (!trade.statsExcluded) {
      const outcome = resolveTradeOutcome(trade, trade.resultR ?? 0);
      // История распознаёт «почти 2R» и подтверждённые тейки даже при ручном закрытии.
      const manual = trade.closeReason === "manual" || trade.closeReason === "external";
      // Для тейка с отметкой явная корректировка R главнее обнуления (TIA, миграция 0028).
      const correctedTake = outcome === "tp" && parseRRRatio(trade.statsRrPreset ?? "") !== null;
      if (!manual || correctedTake || (outcome === "tp" && !isIntuitiveMarkApplied(trade))) {
        bucket.sumR += resolveStatsResultR(trade, outcome) ?? 0;
      }
      bucket.trades += 1;
    }
    bucket.outcomes.push({
      closedAtMs,
      outcome: resolveTradeOutcome({ ...trade, intuitiveOutcome: null }, trade.resultR ?? 0),
    });

    byDay.set(dayKey, bucket);
  }
  return byDay;
}

/** Дни с исходами по времени закрытия — вход правил #20 и #21. */
function toOutcomeDays(byDay: Map<string, DayAggregate>): OutcomeDay[] {
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dayKey, bucket]) => ({
      dayKey,
      outcomes: [...bucket.outcomes]
        .sort((a, b) => a.closedAtMs - b.closedAtMs)
        .map((item) => item.outcome),
    }));
}

/**
 * Был ли этот день выходным. Если в день есть закрытые сделки — он торговый, чем бы
 * календарь ни считал: факт сильнее расчёта. Так прошлые пятницы (до правила #19) и дни,
 * в которые сделка всё же была, не красятся серым.
 */
function isDayOff(dayKey: string, traded: boolean, streakDayOffs: Set<string>): boolean {
  if (traded) return false;
  if (streakDayOffs.has(dayKey)) return true;
  // dayOffWeekdayName сам знает, с какого дня действует каждый выходной (risk/limits.ts):
  // до своей даты включения пятницы и вторники были обычными днями, и красить их серым
  // задним числом значило бы сочинять историю.
  return dayOffWeekdayName(dayKey) !== null;
}

export function calendarCheckDays(year: number, month: number): string[] {
  return Array.from({ length: daysInMonth(year, month) }, (_, i) =>
    scheduleCheckDays(toDayKey(year, month, i + 1))).flat();
}

/**
 * Итоги дней, подтверждённые пользователем только для календаря (история, статистика и
 * риск-план считают сделки как обычно).
 *
 * - 23.11.2026: +1R — сделка дня записана; итог подменяется, только если она учтена
 *   (день без учтённых сделок остаётся пустым).
 * - 24.12.2026: −1R (просьба пользователя от 31.12.2026) — сделки этого дня в приложении
 *   нет, итог показывается и без неё. День с итогом торговый, серым не красится.
 */
const CONFIRMED_DAY_R: Record<string, { r: number; withoutTrades: boolean }> = {
  "2026-11-23": { r: 1, withoutTrades: false },
  "2026-12-24": { r: -1, withoutTrades: true },
};

/**
 * Календарь одного месяца: по дню на каждое число, по возрастанию. История сделок нужна
 * ВСЯ, а не только за месяц: серии #20/#21 идут сквозь дни, и выходной в первых числах
 * месяца мог быть назначен ещё в последних числах прошлого.
 */
export function buildTradingCalendar(input: {
  /** Год и месяц (1–12) календаря. */
  year: number;
  month: number;
  /** Все закрытые сделки — по ним считаются и суммы дней, и выходные за серии. */
  trades: CalendarTradeInput[];
  /** Ключ сегодняшнего ТОРГОВОГО дня: по нему отделяются будущие дни. */
  todayKey: string;
  losingDays?: ReadonlySet<string>;
  winningDays?: ReadonlySet<string>;
  settings: { resetHour: number; tzOffsetMinutes: number };
}): CalendarDay[] {
  const byDay = aggregateByTradingDay(input.trades, input.settings);
  const streakDayOffs = computeStreakDayOffKeys(toOutcomeDays(byDay));

  const winningDays = input.winningDays ?? new Set<string>();
  const days: CalendarDay[] = [];
  for (let day = 1; day <= daysInMonth(input.year, input.month); day += 1) {
    const dayKey = toDayKey(input.year, input.month, day);
    const bucket = byDay.get(dayKey);
    // День, где все сделки исключены из статистики, — без суммы, как день без сделок.
    const total = bucket && bucket.trades > 0 ? roundStatsR(bucket.sumR) : null;
    // Подтверждённый итог (CONFIRMED_DAY_R) подменяет сумму один раз.
    const confirmed = CONFIRMED_DAY_R[dayKey];
    const confirmedR =
      confirmed && (total !== null || confirmed.withoutTrades) ? confirmed.r : null;
    days.push({
      dayKey,
      day,
      weekday: weekdayOfDayKey(dayKey) ?? 0,
      r: confirmedR ?? total,
      trades: bucket?.trades ?? 0,
      dayOff: confirmedR === null && (isDayOff(dayKey, bucket !== undefined, streakDayOffs) ||
        (!bucket && dayKey <= input.todayKey && isTuesdayOff(dayKey, winningDays)) ||
        (!bucket && !!input.losingDays && isSundayOff(dayKey, input.losingDays))),
      future: dayKey > input.todayKey,
    });
  }
  return days;
}
