import { entryModels, type EntryAssessment } from "../risk/entryAssessment.js";
import { getLocalHour } from "../risk/tradingDay.js";
import { mergeHourStats, type HourBaselineEntry } from "./hourBaseline.js";
import { isUnmarkedIntuitive, resolveTradeOutcome, type TradeOutcome } from "./outcome.js";

export type InsightTradeInput = {
  model?: EntryAssessment["model"];
  openedAt: Date;
  closeReason: string | null;
  resultR: number | null;
  /** Нужны, чтобы отличить реальный стоп от стопа, уведённого в прибыль (history/outcome.ts). */
  entryPrice: number | null;
  slPrice: number | null;
  side: string;
  /** Ручной оверрайд исхода из админки (тейк/стоп/БУ) — см. history/outcome.ts. */
  statsOutcome?: string | null;
  /** Отметка «как закрылась бы» у интуитивных сделок — учитывается как исход (history/outcome.ts). */
  intuitiveOutcome?: string | null;
  /** Сделка не учитывается в статистике (trades.stats_excluded) — в часы не идёт. */
  statsExcluded?: boolean;
};

/**
 * Исход сделки для инсайтов «прибыльно/убыточно»: стоп, уведённый в прибыль (ночное
 * правило 1/1, трейлинг-лестница, правило после partial), считается тейком — сделка
 * закончилась в плюс по нашему же решению.
 */
function outcomeOf(trade: InsightTradeInput): TradeOutcome {
  return resolveTradeOutcome(trade, trade.resultR ?? 0);
}

export type HourBucketStat = { hour: number; total: number; tpCount: number };

export type TradeInsights = {
  strategyOutcomes: { model: EntryAssessment["model"]; total: number; tpCount: number }[];
  /**
   * Разбивка по часам ОТКРЫТИЯ: для каждого часа с хотя бы одной закрытой сделкой —
   * сколько всего сделок открыто в этот час и сколько из них дошло до тейка (по исходу,
   * см. outcomeOf). Отсортировано по номеру часа ↑; UI (InsightPanel) сам раскладывает
   * в порядок торгового дня (7ч…6ч) и добивает пустые часы без данных.
   *
   * 11.09.2026 из неё убраны статистика по пресетам R/R,
   * типичный час дневной цели и «время отработки 1/3» — вместе с их расчётами здесь.
   */
  hourlyOutcomes: { hour: number; tpCount: number; total: number }[];
};

const HOURS_IN_DAY = 24;

function emptyHourBuckets(): HourBucketStat[] {
  return Array.from({ length: HOURS_IN_DAY }, (_, hour) => ({ hour, total: 0, tpCount: 0 }));
}

function bucketOutcomes(trades: InsightTradeInput[], tzOffsetMinutes: number) {
  const models = Object.keys(entryModels) as EntryAssessment["model"][];
  const strategyOutcomes = models.map(model => ({ model, total: 0, tpCount: 0 }));
  const buckets = emptyHourBuckets();

  for (const trade of trades) {
    if (trade.resultR === null) continue;
    // Интуитивное вмешательство без отметки: чем бы сделка кончилась — неизвестно, и в
    // винрейт часа она не идёт вовсе (просьба пользователя от 23.11.2026). Как только
    // отметка проставлена, сделка считается обычным тейком или стопом этого часа.
    if (isUnmarkedIntuitive(trade)) continue;
    if (trade.statsExcluded) continue;
    const hour = getLocalHour(trade.openedAt, tzOffsetMinutes);
    const hourBucket = buckets[hour]!;
    const win = outcomeOf(trade) === "tp" ? 1 : 0;
    hourBucket.total++;
    hourBucket.tpCount += win;
    // Старые сделки без модели остаются только в разбивке по часам.
    const strategy = strategyOutcomes.find(item => item.model === trade.model);
    if (strategy) {
      strategy.total++;
      strategy.tpCount += win;
    }
  }

  return { buckets, strategyOutcomes };
}

/**
 * Все часы, в которые открывалась хотя бы одна закрытая сделка, по номеру часа ↑.
 * Пустые часы не шлём — их 24 штуки каждый раз, клиент дорисует их сам (см. TradeInsights).
 */
function hourlyOutcomes(buckets: HourBucketStat[]): TradeInsights["hourlyOutcomes"] {
  return buckets
    .filter((bucket) => bucket.total > 0)
    .map((bucket) => ({ hour: bucket.hour, tpCount: bucket.tpCount, total: bucket.total }));
}

/**
 * Строка закрытой сделки из БД (numeric-колонки drizzle отдаёт строками) — ровно те поля,
 * из которых считаются часы.
 */
export type ClosedTradeRowForInsights = {
  entryAssessment?: Pick<EntryAssessment, "model"> | null;
  openedAt: Date;
  closeReason: string | null;
  resultR: string | null;
  entryPrice: string | null;
  slPrice: string | null;
  side: string;
  statsOutcome: string | null;
  intuitiveOutcome: string | null;
  statsExcluded?: boolean;
};

/** Приведение строки БД ко входу инсайтов — один разбор numeric, одна трактовка. */
export function toInsightInput(row: ClosedTradeRowForInsights): InsightTradeInput {
  return {
    model: row.entryAssessment?.model,
    openedAt: row.openedAt,
    closeReason: row.closeReason,
    resultR: row.resultR !== null ? Number(row.resultR) : null,
    entryPrice: row.entryPrice !== null ? Number(row.entryPrice) : null,
    slPrice: row.slPrice !== null ? Number(row.slPrice) : null,
    side: row.side,
    statsOutcome: row.statsOutcome,
    intuitiveOutcome: row.intuitiveOutcome,
    statsExcluded: row.statsExcluded === true,
  };
}

/**
 * Инсайты по истории сделок для карточки-подсказки на экране "Сделки" (docs/PROJECT.md).
 * Считаются по времени ОТКРЫТИЯ — решение войти принимается именно в этот момент.
 */
export function computeTradeInsights(
  trades: InsightTradeInput[],
  tzOffsetMinutes: number,
  /**
   * Стартовая статистика по часам (history/hourBaseline.ts) — то, что было до этой базы.
   * Складывается ТОЛЬКО здесь: месячная статистика, суммы R и прогресс уровней её не
   * видят и видеть не должны.
   */
  baseline: HourBaselineEntry[] = [],
): TradeInsights {
  const { buckets, strategyOutcomes } = bucketOutcomes(trades, tzOffsetMinutes);
  return { hourlyOutcomes: mergeHourStats(hourlyOutcomes(buckets), baseline), strategyOutcomes };
}
