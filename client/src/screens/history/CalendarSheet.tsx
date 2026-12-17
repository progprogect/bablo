import { useEffect, useState } from "react";
import { ApiError, getTradingCalendar } from "../../api/client";
import type { CalendarDay, TradingCalendar } from "../../api/types";
import { formatSignedRValue } from "../../lib/format";
import { MONTH_LABELS } from "./MonthlyStatCard";

/**
 * Календарь месяца (просьба пользователя от 03.12.2026): по дню — сколько R он принёс,
 * зелёным плюс, красным минус, серым выходной. Нужен как общий вид месяца: карточки
 * месяцев дают итог, список сделок — подробности, а «как шёл месяц по дням» не давало
 * ничего.
 *
 * Считает всё сервер (`GET /api/stats/calendar`, history/calendar.ts): день здесь
 * ТОРГОВЫЙ (сброс в 07:00) и R тот же, что подписан на карточках сделок, — иначе
 * календарь расходился бы со статистикой на ночных сделках.
 */

/** Понедельник первым — как в русском календаре (у BingX, с которого брали вид, воскресенье). */
const WEEKDAY_LABELS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

/** Позиция дня в сетке с понедельником первым: getUTCDay (вс = 0) → 0…6 от понедельника. */
function gridColumn(weekday: number): number {
  return (weekday + 6) % 7;
}

function monthTitle(year: number, month: number): string {
  return `${MONTH_LABELS[month - 1]} ${year}`;
}

/** Предыдущий/следующий месяц без возни с датами. */
function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const index = (year * 12 + (month - 1) + delta);
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function DayCell({ day, isToday }: { day: CalendarDay; isToday: boolean }) {
  const hasResult = day.r !== null && day.r !== 0;
  const isProfit = day.r !== null && day.r > 0;
  const isLoss = day.r !== null && day.r < 0;

  // Фон говорит об исходе дня, а рамка — о «сегодня»: два разных вопроса, два разных
  // средства. Серый выходной намеренно бледнее нуля: в ноль ещё надо было сходить.
  const background = isProfit
    ? "bg-emerald-50"
    : isLoss
      ? "bg-red-50"
      : day.dayOff
        ? "bg-line/40"
        : day.r !== null
          ? "bg-surface"
          : "";

  // День со сделками читается как «число + результат», поэтому число в нём темнее;
  // будущие пустые дни, наоборот, уходят на задний план.
  const dayColor =
    day.r !== null ? "text-slate-600" : day.future ? "text-slate-300" : "text-slate-500";

  return (
    <div
      className={`flex aspect-square flex-col items-center justify-center rounded-xl ${background} ${
        isToday ? "ring-1 ring-accent" : ""
      }`}
    >
      <span className={`text-[13px] leading-none ${dayColor}`}>{day.day}</span>
      {hasResult ? (
        <span
          className={`mt-1 text-[11px] font-medium leading-none ${
            isProfit ? "text-emerald-600" : "text-red-600"
          }`}
        >
          {formatSignedRValue(day.r!)}R
        </span>
      ) : day.r !== null ? (
        // День закрыт в ноль — безубыток дня: показываем, что торговля была.
        <span className="mt-1 text-[11px] leading-none text-slate-400">0</span>
      ) : day.dayOff ? (
        <span className="mt-1 text-[10px] leading-none text-slate-400">вых</span>
      ) : (
        <span className="mt-1 text-[11px] leading-none text-transparent">·</span>
      )}
    </div>
  );
}

/** Итог месяца под сеткой: сумма R и из скольких дней она сложилась. */
function MonthSummary({ days }: { days: CalendarDay[] }) {
  const traded = days.filter((day) => day.r !== null);
  const sumR = traded.reduce((sum, day) => sum + (day.r ?? 0), 0);
  const plusDays = traded.filter((day) => (day.r ?? 0) > 0).length;
  const minusDays = traded.filter((day) => (day.r ?? 0) < 0).length;

  if (traded.length === 0) {
    return <p className="text-center text-sm text-slate-500">В этом месяце сделок нет.</p>;
  }

  return (
    <div className="flex items-baseline justify-between">
      <span className="text-xs text-slate-500">
        <span className="text-emerald-600">{plusDays}</span> в плюс ·{" "}
        <span className="text-red-600">{minusDays}</span> в минус
      </span>
      <span
        className={`text-base font-semibold ${
          sumR > 0 ? "text-emerald-600" : sumR < 0 ? "text-red-600" : "text-slate-600"
        }`}
      >
        {formatSignedRValue(sumR)}R
      </span>
    </div>
  );
}

export function CalendarSheet({ onClose }: { onClose: () => void }) {
  const now = new Date();
  const [{ year, month }, setMonth] = useState({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  });
  const [calendar, setCalendar] = useState<TradingCalendar | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCalendar(null);
    setError(null);
    getTradingCalendar(year, month)
      .then((data) => {
        if (!cancelled) setCalendar(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Не удалось загрузить календарь");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [year, month]);

  // Вперёд дальше текущего месяца не ходим: там нет ни сделок, ни смысла.
  const isCurrentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
  const leadingCells = calendar ? gridColumn(calendar.days[0]?.weekday ?? 1) : 0;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-surface">
      <div
        className="flex items-center justify-between border-b border-line px-4 pb-3"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 16px)" }}
      >
        <h2 className="text-base font-medium text-ink">Календарь</h2>
        <button type="button" onClick={onClose} className="text-sm text-slate-500">
          Закрыть
        </button>
      </div>

      <div className="flex-1 overflow-y-auto py-4">
        <div className="mx-4 flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setMonth(shiftMonth(year, month, -1))}
              className="px-2 py-1 text-lg leading-none text-slate-400"
              aria-label="Предыдущий месяц"
            >
              ‹
            </button>
            <span className="text-sm font-medium text-ink">{monthTitle(year, month)}</span>
            <button
              type="button"
              disabled={isCurrentMonth}
              onClick={() => setMonth(shiftMonth(year, month, 1))}
              className="px-2 py-1 text-lg leading-none text-slate-400 disabled:opacity-30"
              aria-label="Следующий месяц"
            >
              ›
            </button>
          </div>

          <div className="grid grid-cols-7 gap-1">
            {WEEKDAY_LABELS.map((label) => (
              <span key={label} className="pb-1 text-center text-[11px] text-slate-400">
                {label}
              </span>
            ))}
            {calendar &&
              Array.from({ length: leadingCells }, (_, index) => (
                <span key={`lead-${index}`} aria-hidden />
              ))}
            {calendar?.days.map((day) => (
              <DayCell key={day.dayKey} day={day} isToday={day.dayKey === calendar.todayKey} />
            ))}
          </div>

          {error ? (
            <p className="text-center text-sm text-red-600">{error}</p>
          ) : calendar === null ? (
            <p className="text-center text-sm text-slate-500">Загрузка…</p>
          ) : (
            <div className="border-t border-line pt-3">
              <MonthSummary days={calendar.days} />
            </div>
          )}
        </div>

        <p className="mx-4 mt-3 text-[11px] text-slate-400">
          R за торговый день: сделка, закрытая ночью до 07:00, относится к предыдущему дню —
          как и в дневных лимитах. Серым отмечены выходные, включая воскресенье после убыточной среды или четверга.
        </p>
      </div>
    </div>
  );
}
