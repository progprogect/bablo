import { eq, inArray } from "drizzle-orm";
import { getDb } from "../client.js";
import { dailyStats } from "../schema.js";
import { isStrongTakeProfit } from "../../risk/limits.js";
import type { TradeOutcome } from "../../history/outcome.js";

export type DailyStatsRow = typeof dailyStats.$inferSelect;

export async function getDailyStats(dateKey: string): Promise<DailyStatsRow | null> {
  const db = getDb();
  const [row] = await db.select().from(dailyStats).where(eq(dailyStats.date, dateKey)).limit(1);
  return row ?? null;
}

export async function getDailySumR(dateKey: string): Promise<number> {
  const row = await getDailyStats(dateKey);
  return row ? Number(row.sumR) : 0;
}

export type TradeCloseForDailyStats = {
  resultR: number;
  /**
   * Фактический исход сделки (history/outcome.ts), а не сырой closeReason: стоп,
   * уведённый в прибыль ночным правилом, — это тейк, и в счётчик стопов дня он попадать
   * не должен, иначе две прибыльные сделки закрывали бы день правилом «2 стопа».
   */
  outcome: TradeOutcome;
};

/**
 * Прибавляет результат сделки к дневному агрегату, создавая строку при необходимости.
 * Обновляет счётчики стопов/тейков и флаг «за день был тейк ≥ 2R» — они нужны
 * правилам остановки торговли на день (см. risk/limits.ts).
 */
export async function addTradeResultToDailyStats(
  dateKey: string,
  trade: TradeCloseForDailyStats,
): Promise<DailyStatsRow> {
  const db = getDb();
  const existing = await getDailyStats(dateKey);
  const isStopLoss = trade.outcome === "sl";
  const isTakeProfit = trade.outcome === "tp";
  // Тейк ≥ 2R закрывает день сам по себе — стоп до него больше не требуется (02.10.2026).
  const strongTp = isTakeProfit && isStrongTakeProfit(trade.resultR);

  if (!existing) {
    const [created] = await db
      .insert(dailyStats)
      .values({
        date: dateKey,
        sumR: String(trade.resultR),
        tradesCount: 1,
        slCount: isStopLoss ? 1 : 0,
        tpCount: isTakeProfit ? 1 : 0,
        strongTakeProfit: strongTp,
      })
      .returning();
    if (!created) {
      throw new Error("Не удалось создать daily_stats");
    }
    return created;
  }

  const [updated] = await db
    .update(dailyStats)
    .set({
      sumR: String(Number(existing.sumR) + trade.resultR),
      tradesCount: existing.tradesCount + 1,
      slCount: existing.slCount + (isStopLoss ? 1 : 0),
      tpCount: existing.tpCount + (isTakeProfit ? 1 : 0),
      // Флаг только включается (никогда не сбрасывается внутри дня).
      strongTakeProfit: existing.strongTakeProfit || strongTp,
    })
    .where(eq(dailyStats.date, dateKey))
    .returning();
  if (!updated) {
    throw new Error("Не удалось обновить daily_stats");
  }
  return updated;
}

/**
 * Полностью перезаписывает дневной агрегат (для resync после исправления расчёта R).
 */
export async function replaceDailyStats(
  dateKey: string,
  values: {
    sumR: number;
    tradesCount: number;
    slCount: number;
    tpCount: number;
    strongTakeProfit: boolean;
  },
): Promise<DailyStatsRow> {
  const db = getDb();
  const existing = await getDailyStats(dateKey);
  const payload = {
    sumR: String(values.sumR),
    tradesCount: values.tradesCount,
    slCount: values.slCount,
    tpCount: values.tpCount,
    strongTakeProfit: values.strongTakeProfit,
  };

  if (!existing) {
    const [created] = await db
      .insert(dailyStats)
      .values({ date: dateKey, ...payload })
      .returning();
    if (!created) throw new Error("Не удалось создать daily_stats");
    return created;
  }

  const [updated] = await db
    .update(dailyStats)
    .set(payload)
    .where(eq(dailyStats.date, dateKey))
    .returning();
  if (!updated) throw new Error("Не удалось обновить daily_stats");
  return updated;
}

/** Только завершённые дни риск-плана. Отображаемое округление календаря не влияет на лимит. */
export async function listDayResults(keys: string[], todayKey: string) {
  const closed = keys.filter(key => key < todayKey);
  const rows = closed.length ? await getDb().select({ date: dailyStats.date, sumR: dailyStats.sumR })
    .from(dailyStats).where(inArray(dailyStats.date, closed)) : [];
  return {
    losingDays: new Set(rows.filter(row => Number(row.sumR) < 0).map(row => row.date)),
    winningDays: new Set(rows.filter(row => Number(row.sumR) > 0).map(row => row.date)),
  };
}
