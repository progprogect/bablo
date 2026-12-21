import { PreparationSettings } from "./preparation/PreparationSheet";
import { useEffect, useState } from "react";
import { ApiError, getStats, getTradeHistory } from "../api/client";
import { formatSignedR } from "../lib/format";
import type { MonthlyStat, StatsResponse, Trade } from "../api/types";
import { InsightPanel } from "./history/InsightPanel";
import { CalendarSheet } from "./history/CalendarSheet";
import { MonthDetailSheet } from "./history/MonthDetailSheet";
import { MonthlyStatCard } from "./history/MonthlyStatCard";
import { BlockRulesCard } from "./history/BlockRulesCard";
import { AssetsCard } from "../components/AssetsCard";
import { StopDistanceCard } from "./history/StopDistanceCard";
import { ChimeSoundPicker } from "./history/ChimeSoundPicker";
import { NotificationsSection } from "./history/NotificationsSection";
import { TradeRow } from "./history/TradeRow";
import { TradingBlocksSection } from "./history/TradingBlocksSection";
import { WithdrawalsCard } from "./history/WithdrawalsCard";

const PAGE_SIZE = 20;

type Tab = "trades" | "stats" | "withdrawals" | "settings";

export function History() {
  const [trades, setTrades] = useState<Trade[]>([]);
  const [total, setTotal] = useState(0);
  /** Сводка «+R / −R» по всей выборке часа — приходит вместе со страницей при фильтре. */
  const [filterR, setFilterR] = useState<{ positive: number; negative: number } | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [tab, setTab] = useState<Tab>("trades");
  /** Фильтр «Интуитивное вмешательство»: сделки, закрытые не по своему тейку/стопу. */
  const [intuitiveFilter, setIntuitiveFilter] = useState(false);
  const [monthDetail, setMonthDetail] = useState<MonthlyStat | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  /**
   * Фильтр по часу открытия: клик по часу в подсказке (просьба от 23.09.2026). Живёт
   * обычным стейтом — повторный клик и перезагрузка страницы сбрасывают его, как и
   * просил пользователь; в URL и localStorage намеренно не сохраняется.
   */
  const [hourFilter, setHourFilter] = useState<number | null>(null);

  useEffect(() => {
    getStats()
      .then(setStats)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить историю"));
  }, []);

  // Список перезагружается с сервера при смене фильтра: фильтровать уже загруженную
  // страницу нельзя — в ней лежат только первые 20 сделок, и час из подсказки показал бы
  // меньше сделок, чем в ней написано.
  useEffect(() => {
    let cancelled = false;
    getTradeHistory(PAGE_SIZE, 0, hourFilter, intuitiveFilter)
      .then((history) => {
        if (cancelled) return;
        setTrades(history.trades);
        setTotal(history.total);
        setFilterR(
          history.sumPositiveR !== undefined && history.sumNegativeR !== undefined
            ? { positive: history.sumPositiveR, negative: history.sumNegativeR }
            : null,
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Не удалось загрузить историю");
      });
    return () => {
      cancelled = true;
    };
  }, [hourFilter, intuitiveFilter]);

  async function loadMore() {
    setIsLoadingMore(true);
    try {
      const next = await getTradeHistory(PAGE_SIZE, trades.length, hourFilter, intuitiveFilter);
      setTrades((current) => [...current, ...next.trades]);
      setTotal(next.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось загрузить историю");
    } finally {
      setIsLoadingMore(false);
    }
  }

  if (error) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm text-red-600">{error}</p>
      </section>
    );
  }

  if (stats === null) {
    return (
      <section className="flex flex-1 items-center justify-center px-6 text-sm text-slate-500">
        Загрузка…
      </section>
    );
  }

  return (
    <section className="flex flex-1 flex-col gap-6 pt-10">
      <h1 className="px-4 text-lg font-medium text-ink">История</h1>

      {/* Четыре таба в 375px: при px-4/gap-2 ряду нужно 379px и он не влезает (замерено
          23.09.2026). Поджаты отступы, а не названия — запас стал 30px. */}
      <div className="flex justify-center gap-1.5 px-2">
        <TabButton label="Сделки" active={tab === "trades"} onClick={() => setTab("trades")} />
        <TabButton label="Статистика" active={tab === "stats"} onClick={() => setTab("stats")} />
        <TabButton
          label="Выводы"
          active={tab === "withdrawals"}
          onClick={() => setTab("withdrawals")}
        />
        {/* Настройки (бывшие «Уведомления», переименованы 01.10.2026: сюда добавились
            ручные блокировки торговли) — по-прежнему иконка, а не слово: четыре таба в
            375px словами не помещаются (замерено 23.09.2026). */}
        <TabButton
          label="Настройки"
          iconOnly
          active={tab === "settings"}
          onClick={() => setTab("settings")}
        />
      </div>

      {tab === "settings" && (
        <div className="mx-4 flex flex-col gap-3">
          <PreparationSettings />
          <TradingBlocksSection />
          <BlockRulesCard />
          {/* Плечо — рабочий параметр входа, его меняют по ходу торговли. Тот же
              компонент стоит в админке с `manage`: правка плеча там и тут одна и та же,
              разойтись поведением они больше не могут. */}
          <AssetsCard />
          {/* Рядом с плечом: оба параметра про вход и оба проверяются при открытии. */}
          <StopDistanceCard />
          <NotificationsSection />
          <ChimeSoundPicker />
        </div>
      )}

      {tab === "withdrawals" && (
        <div className="mx-4 flex flex-col gap-3">
          <WithdrawalsCard />
        </div>
      )}

      {tab === "trades" && (
        <>
          <InsightPanel
            insights={stats.insights}
            tzOffsetMinutes={stats.tzOffsetMinutes}
            blockedHours={stats.blockedHours ?? []}
            selectedHour={hourFilter}
            onSelectHour={(hour) => setHourFilter((current) => (current === hour ? null : hour))}
          />

          {/* Фильтр «Интуитивное вмешательство» (запрос пользователя от 22.11.2026):
              сделки, закрытые мимо своих SL/TP — вручную на бирже или кнопкой, ещё до
              того как цена дошла до тейка/стопа. Работает вместе с фильтром часа.
              Не кнопка, а кликабельный текст как «показать все» (просьба пользователя
              вечером того же дня); розовый — цвет интуитивных карточек в списке. */}
          <div className="mx-4 -my-3 flex justify-end">
            <button
              type="button"
              aria-label="Интуитивное вмешательство"
              aria-pressed={intuitiveFilter}
              onClick={() => setIntuitiveFilter((current) => !current)}
              className={`text-[11px] font-medium underline-offset-2 hover:underline ${
                intuitiveFilter ? "text-pink-700 underline" : "text-pink-600"
              }`}
            >
              Инт.вм.{intuitiveFilter ? ` · ${total}` : ""}
            </button>
          </div>

          {/* Список уезжает под подсказку, поэтому без этой строки непонятно, почему сделок
              вдруг мало. Она же — кнопка сброса, кроме повторного клика по часу. */}
          {hourFilter !== null && (
            <div className="mx-4 flex items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/[0.07] px-3 py-2">
              <span className="text-xs text-slate-600">
                Открытые в {hourFilter}ч · {total}
                {/* Сводка по R — рядом с числом сделок, чтобы час читался одной строкой:
                    сколько входов и чем они в сумме закончились. Прячем, когда R нет
                    вовсе (обе суммы нулевые), — «+0R / 0R» ничего не сообщает. */}
                {filterR && (filterR.positive !== 0 || filterR.negative !== 0) && (
                  <>
                    <span className="text-slate-400"> · </span>
                    <span className="font-medium text-emerald-600">
                      {formatSignedR(filterR.positive)}
                    </span>
                    <span className="text-slate-400"> / </span>
                    <span className="font-medium text-red-600">
                      {formatSignedR(filterR.negative)}
                    </span>
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => setHourFilter(null)}
                className="text-xs font-medium text-accent underline-offset-2 hover:underline"
              >
                показать все
              </button>
            </div>
          )}

          {trades.length === 0 ? (
            <p className="px-6 text-center text-sm text-slate-500">
              {intuitiveFilter
                ? "Сделок с интуитивным вмешательством нет."
                : hourFilter !== null
                  ? `В ${hourFilter}ч сделок не было.`
                  : "Закрытых сделок пока нет."}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {trades.map((trade) => (
                <TradeRow
                  key={trade.id}
                  trade={trade}
                  onTradeUpdated={(updated) =>
                    setTrades((current) => current.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)))
                  }
                />
              ))}
            </div>
          )}

          {trades.length < total && (
            <button
              type="button"
              onClick={loadMore}
              disabled={isLoadingMore}
              className="mx-4 rounded-xl border border-line py-2 text-sm text-slate-600 disabled:opacity-50"
            >
              {isLoadingMore ? "Загружаю…" : "Показать ещё"}
            </button>
          )}
        </>
      )}

      {tab === "stats" && (
        <div className="mx-4 flex flex-col gap-3">
          {/* «Календарь» (просьба пользователя от 03.12.2026) — первым на вкладке: общий
              вид месяца по дням читается раньше, чем итоги месяцев карточками ниже. */}
          <button
            type="button"
            onClick={() => setCalendarOpen(true)}
            className="rounded-xl border border-line bg-card py-2 text-sm font-medium text-accent shadow-sm"
          >
            Календарь
          </button>
          {/* «График роста депозита» и «Итоги года» убраны 22.11.2026 по просьбе
              пользователя; снимки депозита на сервере продолжают собираться — они
              нужны месячной статистике. */}
          {stats.monthly.length === 0 ? (
            <p className="px-2 text-center text-sm text-slate-500">Пока нет ни одного закрытого месяца.</p>
          ) : (
            stats.monthly.map((stat) => (
              <button
                key={`${stat.year}-${stat.month}`}
                type="button"
                onClick={() => setMonthDetail(stat)}
                className="w-full text-left"
              >
                <MonthlyStatCard stat={stat} />
              </button>
            ))
          )}
        </div>
      )}

      {monthDetail && <MonthDetailSheet stat={monthDetail} onClose={() => setMonthDetail(null)} />}
      {calendarOpen && <CalendarSheet onClose={() => setCalendarOpen(false)} />}
    </section>
  );
}

/**
 * Шестерёнка вкладки «Настройки» (до 01.10.2026 — колокольчик «Уведомлений»): свой SVG в
 * стиле остальных значков приложения (галочка прибыльного часа, замок в подсказке), а не
 * эмодзи — эмодзи выглядит инородно и рисуется по-разному на разных системах.
 * `currentColor` — чтобы активное и неактивное состояние окрашивались тем же правилом,
 * что и текстовые табы.
 */
function GearIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="2.6" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M10 3.2v2M10 14.8v2M16.8 10h-2M5.2 10h-2M14.8 5.2l-1.4 1.4M6.6 13.4l-1.4 1.4M14.8 14.8l-1.4-1.4M6.6 6.6 5.2 5.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Таб экрана «История». `iconOnly` — узкий таб только со значком: label остаётся, но уходит
 * в aria-label, чтобы кнопка оставалась понятной без зрения.
 */
function TabButton({
  label,
  active,
  onClick,
  iconOnly = false,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  iconOnly?: boolean;
}) {
  const tone = active
    ? "bg-accent text-white font-medium"
    : "border border-line text-slate-500";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
      className={`flex items-center justify-center rounded-full py-1.5 text-sm ${tone} ${
        iconOnly ? "px-2.5" : "px-3.5"
      }`}
    >
      {iconOnly ? <GearIcon /> : label}
    </button>
  );
}
