import { listLosingDays } from "../db/repositories/dailyStats.js";
import type { FastifyInstance } from "fastify";
import { listEquityAdjustments } from "../db/repositories/equityAdjustments.js";
import { listEquitySnapshots } from "../db/repositories/equitySnapshots.js";
import { getRiskSettings } from "../db/repositories/settings.js";
import { listAllClosedTrades } from "../db/repositories/trades.js";
import { computeTradeInsights, toInsightInput } from "../history/insights.js";
import {
  computeMonthlyStats,
  toMonthlyStatInput,
  withOrphanWithdrawals,
  type ConfirmedWithdrawalInput,
  type EquityAnchor,
  type MonthlyStatTradeInput,
} from "../history/monthlyStats.js";
import { listLevelWithdrawals } from "../db/repositories/levelWithdrawals.js";
import { listHourBaseline } from "../db/repositories/hourBaseline.js";
import { buildTradingCalendar, calendarCheckDays, toCalendarTradeInput } from "../history/calendar.js";
import { getLocalDateKey, getTradingDayKey } from "../risk/tradingDay.js";
import { listCurrentlyBlockedHours } from "../risk/manualBlocksService.js";
import { requireAuth } from "./plugins/auth-guard.js";

export async function registerStatsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/stats", { preHandler: requireAuth }, async () => {
    const [rows, riskSettings, snapshotRows, adjustmentRows, blockedHours, withdrawalRows, baseline] =
      await Promise.all([
        listAllClosedTrades(),
        getRiskSettings(),
        listEquitySnapshots(),
        listEquityAdjustments(),
        listCurrentlyBlockedHours(),
        listLevelWithdrawals(),
        listHourBaseline(),
      ]);

    const insights = computeTradeInsights(
      rows.map(toInsightInput),
      riskSettings.tzOffsetMinutes,
      baseline,
    );

    const monthlyInputs: MonthlyStatTradeInput[] = rows.map(toMonthlyStatInput);

    // Все дневные снимки эквити: границы месяцев считаются от БЛИЖАЙШЕГО к границе
    // снимка (см. history/monthlyStats.ts), последний снимок — якорь «сейчас»
    // для текущего месяца.
    const snapshots: EquityAnchor[] = snapshotRows.map((row) => ({
      date: row.date,
      equity: Number(row.equity),
      balance: row.balance !== null ? Number(row.balance) : null,
    }));
    const anchor: EquityAnchor | null = snapshots.length > 0 ? snapshots[snapshots.length - 1]! : null;
    // Выведенная на карту прибыль не должна занижать % месяца: она уже лежит в
    // корректировках, а потерявшие корректировку выводы добавляются синтетически
    // (see history/monthlyStats.ts → withOrphanWithdrawals).
    const confirmedWithdrawals: ConfirmedWithdrawalInput[] = withdrawalRows
      .filter((row) => row.withdrawnAt !== null && row.withdrawnUsd !== null)
      .map((row) => ({
        date: getLocalDateKey(row.withdrawnAt!, riskSettings.tzOffsetMinutes),
        amountUsd: Number(row.withdrawnUsd),
        equityAdjustmentId: row.equityAdjustmentId,
      }));
    const adjustments = withOrphanWithdrawals(
      adjustmentRows.map((row) => ({ date: row.date, amountUsd: Number(row.amountUsd) })),
      confirmedWithdrawals,
      adjustmentRows.map((row) => row.id),
    );

    const monthly = computeMonthlyStats(
      monthlyInputs,
      riskSettings.tzOffsetMinutes,
      anchor,
      adjustments,
      new Date(),
      snapshots,
    );

    // Смещение таймзоны риск-плана — по нему сгруппированы часы в insights, по нему же
    // UI (InsightPanel) подсвечивает текущий час: время устройства может не совпадать.
    // blockedHours — часы, закрытые вручную в настройках («История» → «Настройки»,
    // risk/manualBlocks.ts): в подсказке у них замок вместо галочки.
    return { insights, monthly, tzOffsetMinutes: riskSettings.tzOffsetMinutes, blockedHours };
  });

  /**
   * Явное исключение из принципа "без графиков" (docs/PROJECT.md) — по запросу пользователя.
   * Точки берём из equity_snapshots (один снимок в день, см. api/dashboard.ts): график растёт
   * только "вперёд" с момента появления этой таблицы, без восстановления прошлых точек.
   */
  /**
   * Календарь месяца: по дню — сумма R и признак выходного (просьба пользователя от
   * 03.12.2026). Отдельным запросом, а не внутри /stats: календарь открывается кнопкой,
   * и грузить его на каждый заход на экран незачем.
   *
   * История берётся ВСЯ, не только за месяц: выходной за серию в первых числах мог быть
   * назначен ещё в прошлом месяце (см. history/calendar.ts).
   */
  app.get<{ Querystring: { year?: string; month?: string } }>(
    "/stats/calendar",
    { preHandler: requireAuth },
    async (request, reply) => {
      const year = Number(request.query.year);
      const month = Number(request.query.month);
      if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        reply.code(400).send({ error: "Укажите year и month (1–12)" });
        return;
      }

      const [rows, riskSettings] = await Promise.all([listAllClosedTrades(), getRiskSettings()]);
      const todayKey = getTradingDayKey(
        new Date(),
        riskSettings.resetHour,
        riskSettings.tzOffsetMinutes,
      );

      return {
        year,
        month,
        todayKey,
        days: buildTradingCalendar({
          year,
          month,
          trades: rows.map(toCalendarTradeInput),
          losingDays: await listLosingDays(calendarCheckDays(year, month), todayKey),
          todayKey,
          settings: riskSettings,
        }),
      };
    },
  );

  app.get("/stats/equity-history", { preHandler: requireAuth }, async () => {
    const snapshots = await listEquitySnapshots();
    return snapshots.map((snapshot) => ({ date: snapshot.date, equity: Number(snapshot.equity) }));
  });
}
