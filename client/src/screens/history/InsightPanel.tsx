import { entryModels } from "../../../../server/src/risk/entryAssessment";
import { useEffect, useState } from "react";
import type { TradeInsights } from "../../api/types";
import { BlockedMark } from "../../components/BlockedMark";

/** Торговый день начинается в 7ч МСК (час сброса дня, см. risk-settings) — список часов идёт 7ч…6ч. */
const DAY_START_HOUR = 7;
const HOURS_IN_DAY = 24;
const FIRST_VISIBLE_HOUR = 11;
const LAST_VISIBLE_HOUR = 21;
const TOGGLE_CLASS = "self-start text-xs font-medium text-accent underline-offset-2 hover:underline";
/** Час считается прибыльным, если тейков НЕ МЕНЬШЕ половины (ровно 50% тоже — уточнение от 30.08.2026). */
const STRONG_SHARE = 0.5;

/** Час со сделками, но без тейков (0%), всё равно рисуем тонкой полоской — иначе он
 *  неотличим от часа, в который сделок не было вовсе (так же сделано в детализации месяца). */
const MIN_BAR_PCT = 3;

const HOUR_MS = 3_600_000;

function localHour(atMs: number, tzOffsetMinutes: number): number {
  return new Date(atMs + tzOffsetMinutes * 60_000).getUTCHours();
}

/**
 * Текущий час в таймзоне риск-плана (её же отдаёт /api/stats): подсветка «сейчас» должна
 * совпадать с часами гистограммы, а время устройства может быть другим. Пересчитывается
 * на границе часа, чтобы подсветка переезжала без перезагрузки экрана.
 */
function useCurrentHour(tzOffsetMinutes: number): number {
  const [hour, setHour] = useState(() => localHour(Date.now(), tzOffsetMinutes));

  useEffect(() => {
    let timer = 0;
    const tick = () => {
      const now = Date.now();
      setHour(localHour(now, tzOffsetMinutes));
      // Граница часа: смещение таймзоны кратно минутам, поэтому считаем её по сдвинутой шкале.
      const shifted = now + tzOffsetMinutes * 60_000;
      const msIntoHour = ((shifted % HOUR_MS) + HOUR_MS) % HOUR_MS;
      timer = window.setTimeout(tick, HOUR_MS - msIntoHour + 1_000);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [tzOffsetMinutes]);

  return hour;
}

/** Полоски растут от нуля при появлении карточки — иначе гистограмма «прыгает» готовой. */
function useGrown(): boolean {
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setGrown(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, []);
  return grown;
}

/**
 * Милая галочка у сильных часов: мягкий мятный кружок с округлым чеком — вместо
 * тяжёлого эмодзи ✅ (просьба от 30.08.2026). Цвет тот же, что у прибыли в истории.
 */
function StrongMark() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-label="Винрейт от 50%">
      <circle cx="8" cy="8" r="8" className="fill-emerald-100" />
      <path
        d="M4.6 8.4 L7 10.8 L11.4 5.6"
        className="stroke-emerald-600"
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type HourEntry = TradeInsights["hourlyOutcomes"][number];

/**
 * Строка гистограммы: час, полоса доли тейков относительно 100%, счёт и процент.
 * Прибыльные часы (≥ STRONG_SHARE) — мятная полоса и галочка, остальные — нейтрально-серая
 * (не красная: слабые часы не должны тянуть на себя внимание — просьба от 11.09.2026).
 * Засечка посередине дорожки — те самые 50%. Текущий час подсвечен акцентом.
 */
function HourBar({
  hour,
  entry,
  isNow,
  isBlocked,
  isSelected,
  onSelect,
  grown,
}: {
  hour: number;
  entry: HourEntry | undefined;
  isNow: boolean;
  isBlocked: boolean;
  isSelected: boolean;
  onSelect: (hour: number) => void;
  grown: boolean;
}) {
  const total = entry?.total ?? 0;
  // Час без сделок не фильтруем: список гарантированно пустой, это тупик.
  const isSelectable = total > 0;

  // Выбранный час подсвечивается рамкой и белой подложкой, а «сейчас» — мягкой заливкой
  // акцента: два состояния могут совпасть на одном часе, поэтому они специально разные.
  const rowTone = isSelected
    ? "bg-card ring-1 ring-inset ring-accent"
    : isNow
      ? "bg-accent/[0.07] ring-1 ring-inset ring-accent/25"
      : "";

  return (
    <li aria-current={isNow ? "time" : undefined}>
      <button
        type="button"
        disabled={!isSelectable}
        aria-pressed={isSelected}
        onClick={() => onSelect(hour)}
        className={`flex w-full items-center gap-1.5 rounded-lg py-1 pl-1 pr-1.5 text-left transition-colors ${rowTone} ${
          isSelectable ? "active:bg-accent/10" : "cursor-default"
        }`}
      >
        <span className="flex w-1.5 shrink-0 justify-center">
          {isNow && (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-accent" />
              <span className="sr-only">сейчас</span>
            </>
          )}
        </span>
        <span
          className={`w-6 shrink-0 text-[11px] tabular-nums ${
            isNow
              ? "font-semibold text-accent"
              : total > 0
                ? "text-slate-600"
                : "text-slate-400"
          }`}
        >
          {hour}ч
        </span>
        <WinRateBar entry={entry} grown={grown} isBlocked={isBlocked} />
      </button>
    </li>
  );
}

/**
 * Все 24 часа торгового дня подряд, 7ч…6ч (решение от 30.08.2026). С 11.09.2026 это не
 * текст, а горизонтальная гистограмма: длина полосы — доля тейков от 100%, так сильные и
 * слабые часы видно, не читая цифр.
 */
function HoursChart({
  items,
  tzOffsetMinutes,
  blockedHours,
  selectedHour,
  onSelectHour,
}: {
  items: HourEntry[];
  tzOffsetMinutes: number;
  blockedHours: number[];
  selectedHour: number | null;
  onSelectHour: (hour: number) => void;
}) {
  const [morningExpanded, setMorningExpanded] = useState(false);
  const [nightExpanded, setNightExpanded] = useState(false);
  const currentHour = useCurrentHour(tzOffsetMinutes);
  const grown = useGrown();

  const blocked = new Set(blockedHours);
  const byHour = new Map(items.map((entry) => [entry.hour, entry]));
  const allHours = Array.from({ length: HOURS_IN_DAY }, (_, i) => (DAY_START_HOUR + i) % HOURS_IN_DAY);
  const hours = allHours.slice(
    morningExpanded ? 0 : FIRST_VISIBLE_HOUR - DAY_START_HOUR,
    nightExpanded ? HOURS_IN_DAY : LAST_VISIBLE_HOUR - DAY_START_HOUR + 1,
  );

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={morningExpanded}
        onClick={() => setMorningExpanded((current) => !current)}
        className={TOGGLE_CLASS}
      >
        {morningExpanded ? "скрыть" : "показать 7ч–10ч"}
      </button>
      <ul className="-mx-1 flex flex-col">
        {hours.map((hour) => (
          <HourBar
            key={hour}
            hour={hour}
            entry={byHour.get(hour)}
            isNow={hour === currentHour}
            isBlocked={blocked.has(hour)}
            isSelected={hour === selectedHour}
            onSelect={onSelectHour}
            grown={grown}
          />
        ))}
      </ul>
      {blocked.size > 0 && (
        <p className="text-[11px] text-slate-400">Замок — час закрыт, сделки в нём не открыть</p>
      )}
      <button
        type="button"
        aria-expanded={nightExpanded}
        onClick={() => setNightExpanded((current) => !current)}
        className={TOGGLE_CLASS}
      >
        {nightExpanded ? "свернуть" : "показать 22ч–6ч"}
      </button>
    </div>
  );
}

/**
 * Карточка «Винрейт» над списком сделок. С 11.09.2026 в ней остались ТОЛЬКО часы:
 * статистика по пресетам R/R, типичный час дневной цели и «время отработки 1/3»
 * убраны по просьбе пользователя (серверные расчёты удалены вместе с ними).
 *
 * Пустая сетка часов показывается ТОЖЕ (просьба пользователя от 02.11.2026, после
 * переезда на новую базу): раньше панель пряталась целиком, пока нет ни одной закрытой
 * сделки, и экран выглядел сломанным. Теперь видно разметку суток и подпись, что часы
 * заполнятся после первых сделок.
 */
export function InsightPanel({
  insights,
  tzOffsetMinutes,
  blockedHours,
  selectedHour = null,
  onSelectHour,
}: {
  insights: TradeInsights;
  tzOffsetMinutes: number;
  blockedHours: number[];
  /** Час, по которому сейчас отфильтрован список сделок под подсказкой (или null). */
  selectedHour?: number | null;
  onSelectHour?: (hour: number) => void;
}) {
  const hourlyOutcomes = insights.hourlyOutcomes ?? [];
  const isEmpty = hourlyOutcomes.length === 0;

  return (
    <div className="mx-4 flex flex-col gap-2 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <h3 className="text-sm font-medium text-ink">Винрейт</h3>
      <HoursChart
        items={hourlyOutcomes}
        tzOffsetMinutes={tzOffsetMinutes}
        blockedHours={blockedHours}
        selectedHour={selectedHour}
        onSelectHour={onSelectHour ?? (() => {})}
      />
      {isEmpty && (
        <p className="text-[11px] text-slate-400">
          Часы заполнятся после первых закрытых сделок — или когда восстановишь историю в
          админке.
        </p>
      )}
    </div>
  );
}

function WinRateBar({ entry, grown, isBlocked = false }: {
  entry?: { tpCount: number; total: number }; grown: boolean; isBlocked?: boolean;
}) {
  const { tpCount, total } = entry ?? { tpCount: 0, total: 0 };
  const share = total > 0 ? tpCount / total : null;
  const pct = share !== null ? Math.round(share * 100) : null;
  const isStrong = share !== null && share >= STRONG_SHARE;
  return (
    <>
      <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-line/70">
        {/* Засечка ровно на половине дорожки — граница «прибыльного» часа. Лежит ПОД полосой:
            у сильных часов её закрывает заливка, у слабых видно, сколько не дотянули. */}
        <span className="absolute inset-y-0 left-1/2 w-px bg-slate-900/10" />
        {pct !== null && (
          <span
            className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-out ${
              isStrong
                ? "bg-gradient-to-r from-emerald-400 to-emerald-500"
                : "bg-gradient-to-r from-slate-300 to-slate-400"
            }`}
            style={{ width: `${grown ? Math.max(pct, MIN_BAR_PCT) : 0}%` }}
          />
        )}
      </span>
      <span className="min-w-9 shrink-0 text-right text-[11px] tabular-nums text-slate-400">
        {total > 0 ? `${tpCount}/${total}` : "—"}
      </span>
      <span
        className={`w-8 shrink-0 text-right text-[11px] font-medium tabular-nums ${
          isStrong ? "text-emerald-600" : "text-slate-500"
        }`}
      >
        {pct !== null ? `${pct}%` : ""}
      </span>
      {/* Замок (час закрыт вручную, правило #10) главнее галочки сильного часа:
          блокировка — решение пользователя и от винрейта часа не зависит. */}
      <span className="w-3.5 shrink-0">
        {isBlocked ? <BlockedMark label="час закрыт для торговли" /> : isStrong ? <StrongMark /> : null}
      </span>
    </>
  );
}

export function StrategiesCard({ insights }: { insights: TradeInsights }) {
  const grown = useGrown();
  return (
    <section className="mx-4 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <h2 className="text-sm font-medium text-ink">Винрейт по сетапам</h2>
      <p className="mt-1 text-xs text-slate-500">Тейки / сделки за всё время</p>
      <ul className="mt-5 flex flex-col gap-5">
        {Object.entries(entryModels).map(([id, name]) => (
          <li key={id}>
            <h3 className="text-sm font-medium text-ink">{name}</h3>
            <div className="mt-1.5 flex items-center gap-1.5">
              <WinRateBar entry={insights.strategyOutcomes?.find(item => item.model === id)} grown={grown} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
