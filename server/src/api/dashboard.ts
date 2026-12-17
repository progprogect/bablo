import { applyDayOffNotice } from "../risk/dayNotices.js";
import type { FastifyInstance } from "fastify";
import { BingXApiError, getBalance } from "../bingx/client.js";
import { listActiveAssets } from "../db/repositories/assets.js";
import { captureEquitySnapshotIfMissing } from "../db/repositories/equitySnapshots.js";
import { getBingxCredentials, getRiskSettings } from "../db/repositories/settings.js";
import { listDayNotices } from "../risk/dayNoticesService.js";
import { getRiskSnapshot } from "../risk/service.js";
import { getLocalDateKey } from "../risk/tradingDay.js";
import { reconcileActiveTradeIfExchangeFlat } from "../realtime/manager.js";
import { getActiveTradeView, getExternalPositions } from "../trades/service.js";
import { requireAuth } from "./plugins/auth-guard.js";

/**
 * Лениво фиксирует эквити на сегодняшний календарный день — не чаще одного раза
 * (captureEquitySnapshotIfMissing не перезаписывает существующий снимок). Без этого
 * "% к депозиту" в месячной статистике невозможно посчитать для месяцев без снимков —
 * истории баланса до сих пор не было. Best-effort: ошибка не должна портить дашборд.
 */
async function captureTodaysEquity(
  equity: string | number | null | undefined,
  balance: string | number | null | undefined,
): Promise<void> {
  const value = Number(equity);
  if (!Number.isFinite(value)) return;
  // balance — без нереализованного PnL: только он сходится с начислениями BingX,
  // поэтому сверка месяца считается по нему (см. history/monthlyStats.ts).
  const balanceValue = Number(balance);
  try {
    const settings = await getRiskSettings();
    const dateKey = getLocalDateKey(new Date(), settings.tzOffsetMinutes);
    await captureEquitySnapshotIfMissing(
      dateKey,
      value,
      Number.isFinite(balanceValue) ? balanceValue : null,
    );
  } catch (error) {
    console.error("[dashboard] не удалось сохранить снимок эквити:", error);
  }
}

export async function registerDashboardRoutes(app: FastifyInstance): Promise<void> {
  app.get("/dashboard", { preHandler: requireAuth }, async () => {
    const [credentials, assets, activeTrade, risk, dayNotices] = await Promise.all([
      getBingxCredentials(),
      listActiveAssets(),
      getActiveTradeView(),
      getRiskSnapshot(),
      listDayNotices(),
    ]);
    const notices = applyDayOffNotice(
      dayNotices, risk.activeLocks.some(lock => lock.type === "weekday_day_off"),
    );
    const externalPositions = await getExternalPositions(activeTrade?.symbol);

    // Позиции на бирже нет, а сделка в БД активна — ACCOUNT_UPDATE о закрытии потерян
    // (обрыв WS при работающем сервере). Запускаем ту же досверку, что и при старте
    // сервера, не дожидаясь её здесь: она найдёт исполнившийся SL/TP, запишет реальную
    // причину/результат и эмитнет refresh — клиент перезагрузит дашборд по SSE уже
    // с закрытой сделкой. Событийный триггер (загрузка дашборда), не поллинг.
    if (activeTrade?.positionFlat) {
      void reconcileActiveTradeIfExchangeFlat();
    }

    if (!credentials) {
      return {
        balance: null,
        balanceError: "Ключи BingX не настроены — добавьте их в админке",
        assets,
        activeTrade,
        externalPositions,
        risk,
        notices,
      };
    }

    try {
      const balance = await getBalance(credentials);
      void captureTodaysEquity(balance.equity, balance.balance);
      return { balance, balanceError: null, assets, activeTrade, externalPositions, risk, notices };
    } catch (error) {
      const message =
        error instanceof BingXApiError ? error.message : "Не удалось получить баланс BingX";
      return { balance: null, balanceError: message, assets, activeTrade, externalPositions, risk, notices };
    }
  });
}
