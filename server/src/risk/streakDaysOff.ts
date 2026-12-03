import type { TradeOutcome } from "../history/outcome.js";
import { weekdayOfDayKey, type Block, type RiskLimitsConfig } from "./limits.js";
import { getNextDayKey, getResetAtAfterTradingDay } from "./tradingDay.js";

/**
 * Исходы закрытых сделок одного торгового дня, по возрастанию времени закрытия.
 * Дни без сделок в список не попадают (см. risk/service.ts → toOutcomeDays).
 */
export type OutcomeDay = {
  dayKey: string;
  outcomes: TradeOutcome[];
};

/**
 * Два правила «выходной после серии» (запрос пользователя от 17.11.2026). Оба закрывают
 * торговлю до конца ТЕКУЩЕГО торгового дня и на ВЕСЬ следующий, потом торговля идёт как
 * обычно:
 *
 * - **Правило #20 «пять тейков подряд»**: пятая подряд сделка, закрытая тейком, даёт
 *   выходной. Серия идёт сквозь дни; её обрывает только стоп; безубыток и ручное/внешнее
 *   закрытие нейтральны — не считаются и не обнуляют. После срабатывания серия считается
 *   заново — «каждый раз».
 *   Смысл: длинная серия прибыли расслабляет не хуже серии убытков; пауза на пике —
 *   дёшево купленная дисциплина.
 *
 * - **Правило #21 «стопы на стыке дней»**: КРАЙНЯЯ сделка предыдущего торгового дня и
 *   ПЕРВАЯ сделка текущего — обе закрыты стопом. «Предыдущий день» — последний день, в
 *   котором вообще были закрытые сделки, а не календарный вчера: выходные и паузы между
 *   ними картину не меняют. Исход краевых сделок берётся строго: безубыток или ручное
 *   закрытие на краю — не стоп, правило не срабатывает.
 *   Смысл: закончить день стопом и начать следующий со стопа — признак, что рынок
 *   не читается; продолжать в тот же день не стоит.
 *
 * У обоих правил один исключённый день — ЧЕТВЕРГ (просьба пользователя от 03.12.2026):
 * если выходной выпадает на четверг, он не назначается вовсе, см. THURSDAY ниже.
 *
 * Состояние не хранится: оно выводится из истории закрытых сделок, поэтому переразметка
 * исхода в админке чинит оба правила сама.
 *
 * «Тейк» и «стоп» здесь — исход по экономике сделки (history/outcome.ts): стоп, уведённый
 * в прибыль, — это тейк.
 */

/** Сколько тейков подряд дают выходной (правило #20). */
export const TAKE_STREAK_LENGTH = 5;

/**
 * Торговый день, с которого правила #20/#21 начали действовать. Более ранние сделки в
 * сериях не участвуют: в день выката правила сработали задним числом — серия, сложившаяся
 * ДО их появления (крайний стоп накануне + первый стоп в день выката), мгновенно закрыла
 * день и назначила выходной, которого пользователь не просил (замечание от 17.11.2026).
 * Правило должно начинать жизнь с чистого листа, как и любое новое правило риск-плана.
 */
export const STREAK_RULES_SINCE_DAY = "2026-11-17";

/** Дни с даты включения правил; ключи — ISO (YYYY-MM-DD), сравнение строк корректно. */
function sinceActivation(days: OutcomeDay[], sinceDayKey: string): OutcomeDay[] {
  return days.filter((day) => day.dayKey >= sinceDayKey);
}

/**
 * Четверг (Date#getUTCDay: 0 — вс … 4 — чт) — день, который остаётся торговым всегда
 * (просьба пользователя от 03.12.2026: «четверг это день, когда у меня чаще всего тейки,
 * поэтому он должен оставаться всегда доступным для торговли»).
 *
 * Выходной за серию — это ВСЕГДА следующий день после срабатывания, поэтому «выходной
 * выпал на четверг» значит ровно «правило сработало в среду»: отдельного ключа дня
 * считать не нужно. Сам день срабатывания закрывается как обычно — исключение снимает
 * только выходной (её формулировка: «исключение ВЫХОДНОГО дня, если выходной попадает
 * на четверг»). Поэтому серия, сложившаяся в сам четверг, этот четверг всё равно
 * закрывает: торговый день ей уже испорчен, а под защитой — следующий.
 */
const THURSDAY = 4;
const WEDNESDAY = THURSDAY - 1;

/** Выпадает ли выходной за срабатывание этого дня на четверг (то есть день — среда). */
export function dayOffWouldBeThursday(dayKey: string): boolean {
  return weekdayOfDayKey(dayKey) === WEDNESDAY;
}

/** День, в который правило сработало в последний раз, или null — не срабатывало. */
export type StreakTrigger = { dayKey: string } | null;

/**
 * Правило #20: последний день, в который набрался пятый тейк подряд. Счётчик идёт сквозь
 * дни, стоп его обнуляет, безубыток/ручное закрытие нейтральны; после срабатывания
 * серия начинается заново. Возвращается ПОСЛЕДНЕЕ срабатывание: прежние и так истекли
 * по сроку блокировки.
 */
export function computeTakeStreakTrigger(
  days: OutcomeDay[],
  sinceDayKey: string = STREAK_RULES_SINCE_DAY,
): StreakTrigger {
  const triggerDays = takeStreakTriggerDays(days, sinceDayKey);
  const last = triggerDays[triggerDays.length - 1];
  return last === undefined ? null : { dayKey: last };
}

/**
 * ВСЕ дни, в которые сработало правило #20, по возрастанию. Блокировке нужен только
 * последний (прежние истекли по сроку), а календарю — каждый: по ним рисуются прошедшие
 * выходные (history/calendar.ts).
 */
export function takeStreakTriggerDays(
  days: OutcomeDay[],
  sinceDayKey: string = STREAK_RULES_SINCE_DAY,
): string[] {
  let streak = 0;
  const triggers: string[] = [];
  for (const day of sinceActivation(days, sinceDayKey)) {
    for (const outcome of day.outcomes) {
      if (outcome === "sl") {
        streak = 0;
        continue;
      }
      if (outcome !== "tp") continue;
      streak += 1;
      if (streak >= TAKE_STREAK_LENGTH) {
        triggers.push(day.dayKey);
        streak = 0;
      }
    }
  }
  return triggers;
}

/**
 * Правило #21: сработало ли «стопы на стыке дней» СЕГОДНЯ. Триггер всегда привязан к
 * текущему дню: прошлые стыки уже отжили свои блокировки, пересчитывать их незачем.
 */
export function computeEdgeStopsTrigger(
  days: OutcomeDay[],
  todayKey: string,
  sinceDayKey: string = STREAK_RULES_SINCE_DAY,
): StreakTrigger {
  return edgeStopsTriggerDays(days, sinceDayKey).includes(todayKey) ? { dayKey: todayKey } : null;
}

/**
 * ВСЕ дни, в которые сработало правило #21, по возрастанию: день открылся стопом, а
 * предыдущий день СО СДЕЛКАМИ стопом закрылся. Блокировке интересен только сегодняшний
 * (прошлые стыки отжили свои сроки), календарю — все.
 */
export function edgeStopsTriggerDays(
  days: OutcomeDay[],
  sinceDayKey: string = STREAK_RULES_SINCE_DAY,
): string[] {
  const visible = sinceActivation(days, sinceDayKey);
  const triggers: string[] = [];
  for (let index = 1; index < visible.length; index += 1) {
    const today = visible[index]!;
    if (today.outcomes[0] !== "sl") continue;
    // Предыдущий день С СДЕЛКАМИ: toOutcomeDays не создаёт пустых дней, поэтому это
    // просто предыдущий элемент списка. День до включения правила «предыдущим» не
    // считается — серия не может начаться раньше самого правила.
    const previous = visible[index - 1]!;
    if (previous.outcomes.length === 0) continue;
    if (previous.outcomes[previous.outcomes.length - 1] !== "sl") continue;
    triggers.push(today.dayKey);
  }
  return triggers;
}

/**
 * Дни, которые правила #20 и #21 сделали ВЫХОДНЫМИ, — то есть следующие за днями
 * срабатывания, кроме отменённых исключением четверга. Нужны календарю (history/
 * calendar.ts), чтобы прошедший выходной был виден серым, а не пустым днём без сделок.
 */
export function computeStreakDayOffKeys(
  days: OutcomeDay[],
  sinceDayKey: string = STREAK_RULES_SINCE_DAY,
): Set<string> {
  const dayOffs = new Set<string>();
  for (const dayKey of [
    ...takeStreakTriggerDays(days, sinceDayKey),
    ...edgeStopsTriggerDays(days, sinceDayKey),
  ]) {
    if (dayOffWouldBeThursday(dayKey)) continue;
    const next = getNextDayKey(dayKey);
    if (next !== null) dayOffs.add(next);
  }
  return dayOffs;
}

/**
 * Блокировка «день закрыт + следующий выходной» по сработавшему правилу, или null —
 * не срабатывало либо срок уже вышел. День срабатывания заканчивается сбросом,
 * сверху ровно один полный день.
 *
 * Исключение — четверг (см. THURSDAY): если выходной пришёлся бы на него, сверху не
 * добавляется ничего, блокировка живёт только до конца дня срабатывания. Тогда и текст
 * берётся второй — обещать выходной, которого не будет, нельзя: под причиной идёт
 * таймер, и он покажет сброс уже завтра утром.
 */
export function buildStreakDayOffBlock(
  now: Date,
  trigger: StreakTrigger,
  block: {
    type: Block["type"];
    reason: string;
    /** Текст на случай, когда выходной отменён исключением четверга. */
    reasonWithoutDayOff: string;
  },
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
): Block | null {
  if (trigger === null) return null;
  const skipDayOff = dayOffWouldBeThursday(trigger.dayKey);
  const until = getResetAtAfterTradingDay(
    trigger.dayKey,
    skipDayOff ? 0 : 1,
    config.resetHour,
    config.tzOffsetMinutes,
  );
  if (until === null || until <= now) return null;
  return {
    type: block.type,
    reason: skipDayOff ? block.reasonWithoutDayOff : block.reason,
    until,
  };
}

/** Тексты блокировок — короткие, под плашку с таймером (≤ 60 символов). */
export const TAKE_STREAK_REASON = "5 тейков подряд — заслуженный выходной";
export const EDGE_STOPS_REASON = "Стоп на закрытии дня и стоп с утра — выходной";

/**
 * Те же причины, когда выходной отменён исключением четверга: про выходной в них ни
 * слова — закрыт только остаток сегодняшнего дня.
 */
export const TAKE_STREAK_REASON_NO_DAY_OFF = "5 тейков подряд — на сегодня достаточно";
export const EDGE_STOPS_REASON_NO_DAY_OFF = "Стоп вчера на закрытии и стоп с утра — на сегодня всё";
