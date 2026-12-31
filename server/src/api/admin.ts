import { adminLocks, dismissLock } from "../risk/lockService.js";
import type { FastifyInstance } from "fastify";
import { BingXApiError, EXCHANGE_ERROR_STATUS, getBalance } from "../bingx/client.js";
import {
  createAsset,
  deleteAsset,
  listAssets,
  updateAsset,
  type CreateAssetInput,
  type UpdateAssetInput,
} from "../db/repositories/assets.js";
import {
  getBingxCredentials,
  setBingxCredentials,
  getRiskSettings,
  setRiskSettings,
  type RiskSettings,
} from "../db/repositories/settings.js";
import { listRiskLevelDefs, listRiskLevels, updateRiskLevel } from "../db/repositories/riskLevels.js";
import { getOrCreateRiskState, updateRiskState } from "../db/repositories/riskState.js";
import { toRiskState, validateManualRiskState } from "../risk/manualState.js";
import {
  DEFAULT_IMPORT_DAYS,
  previewBingxImport,
  runBingxImport,
} from "../history/bingxImportService.js";
import { listHourBaseline, replaceHourBaseline } from "../db/repositories/hourBaseline.js";
import { parseHourBaseline, type HourBaselineEntry } from "../history/hourBaseline.js";
import { getActiveTrade } from "../db/repositories/trades.js";
import { resetAccountData } from "../db/repositories/accountReset.js";
import { reclassifyExternalTrades } from "../trades/reclassify.js";
import {
  listTradesForStatsRrAdmin,
  listTradesNeedingCloseReason,
  recalculateTradeResult,
  setTradeCloseReasonManual,
  setTradeResultManual,
  setTradeStatsOutcome,
  setTradeStatsRrPreset,
  TradeError,
} from "../trades/service.js";
import { resyncTradingDayRisk } from "../risk/service.js";
import {
  createEquityAdjustment,
  deleteEquityAdjustment,
  listEquityAdjustments,
} from "../db/repositories/equityAdjustments.js";
import { upsertEquitySnapshot } from "../db/repositories/equitySnapshots.js";
import { eventBus } from "../events/bus.js";
import { getLocalDateKey } from "../risk/tradingDay.js";
import { resyncMarketSymbols, restartAccountStream } from "../realtime/manager.js";
import { stopTracking } from "../tracker/activeTradeTracker.js";
import { requireAuth } from "./plugins/auth-guard.js";

const MAX_LEVERAGE = 125;

/**
 * Границы минимума расстояния до стопа, % от цены входа. Те же числа проверяет клиент
 * (client/src/screens/history/StopDistanceCard.tsx) и правка общих границ ниже.
 */
const MIN_STOP_PCT = 0.01;
const MAX_STOP_PCT = 100;

/** Число с процентом до сотых — дальше знаков проверка всё равно не различает. */
function parseStopPct(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < MIN_STOP_PCT || value > MAX_STOP_PCT) return null;
  return Math.round(value * 100) / 100;
}

function isValidLeverage(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_LEVERAGE;
}

function normalizeSymbol(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : null;
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value: unknown): value is string {
  return typeof value === "string" && DATE_KEY_PATTERN.test(value) && !Number.isNaN(new Date(value).getTime());
}

export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);

  app.get("/admin/locks", async () => adminLocks());
  app.post<{ Body: { key?: unknown } }>("/admin/locks/dismiss", async (request, reply) => {
    const key = request.body?.key;
    if (typeof key !== "string" || !key || key.length > 512) {
      return reply.code(400).send({ error: "Выберите одно ограничение" });
    }
    if (!(await dismissLock(key))) {
      return reply.code(409).send({ error: "Ограничение изменилось или уже снято. Обновите список." });
    }
    eventBus.emitTyped("refresh", { reason: "lock.dismissed" });
    return { ok: true };
  });

  // --- BingX ключи ---

  app.get("/admin/bingx-key", async () => {
    const credentials = await getBingxCredentials();
    return { configured: credentials !== null };
  });

  app.post<{ Body: { apiKey?: string; secretKey?: string } }>(
    "/admin/bingx-key",
    async (request, reply) => {
      const { apiKey, secretKey } = request.body ?? {};
      if (!apiKey?.trim() || !secretKey?.trim()) {
        reply.code(400).send({ error: "Укажите apiKey и secretKey" });
        return;
      }

      const credentials = { apiKey: apiKey.trim(), secretKey: secretKey.trim() };

      try {
        const balance = await getBalance(credentials);
        await setBingxCredentials(credentials);
        // Рестарт account-стрима не должен ломать сохранение ключей: ключи уже валидны
        // и записаны в БД, даже если WS не поднялся с первой попытки.
        try {
          await restartAccountStream();
        } catch (streamError) {
          request.log.warn({ err: streamError }, "Ключи сохранены, но account-стрим не перезапустился");
        }
        const equity = balance.equity ?? balance.balance ?? null;
        return { configured: true, balance, equity };
      } catch (error) {
        const message = error instanceof BingXApiError ? error.message : "Не удалось подключиться к BingX";
        reply.code(EXCHANGE_ERROR_STATUS).send({ error: message });
      }
    },
  );

  /**
   * Разовая актуализация баланса по кнопке в админке. Дашборд и так запрашивает баланс
   * при каждой загрузке, поэтому ценность кнопки в другом: она ПЕРЕЗАПИСЫВАЕТ снимок
   * эквити на сегодня. Обычный снимок создаётся лениво один раз за день (первая загрузка
   * дашборда) и дальше не обновляется, а от него считаются «депозит на конец месяца» и %
   * за месяц (history/monthlyStats.ts) — после сделок или пополнения его полезно освежить.
   * Разовый событийный запрос к BingX, не поллинг (docs/ARCHITECTURE.md).
   */
  app.post("/admin/refresh-balance", async (_request, reply) => {
    const credentials = await getBingxCredentials();
    if (!credentials) {
      reply.code(400).send({ error: "Ключи BingX не настроены — сначала сохраните их" });
      return;
    }

    try {
      const balance = await getBalance(credentials);
      const equityValue = Number(balance.equity);
      // balance без нереализованного PnL — именно он сходится с начислениями BingX.
      const balanceValue = Number(balance.balance);
      const settings = await getRiskSettings();
      const date = getLocalDateKey(new Date(), settings.tzOffsetMinutes);

      const snapshotUpdated = Number.isFinite(equityValue);
      if (snapshotUpdated) {
        await upsertEquitySnapshot(
          date,
          equityValue,
          Number.isFinite(balanceValue) ? balanceValue : null,
        );
      }

      // Дашборд перезапросит снимок по SSE — баланс обновится и на других открытых вкладках.
      eventBus.emitTyped("refresh", { reason: "balance.refreshed" });
      return { date, equity: balance.equity, balance: balance.balance, snapshotUpdated };
    } catch (error) {
      const message =
        error instanceof BingXApiError ? error.message : "Не удалось получить баланс BingX";
      reply.code(EXCHANGE_ERROR_STATUS).send({ error: message });
    }
  });

  // --- Сброс данных перед подключением другого BingX-аккаунта ---

  app.post("/admin/reset-account-data", async (_request, reply) => {
    const activeTrade = await getActiveTrade();
    if (activeTrade) {
      reply.code(409).send({ error: "Нельзя сбросить данные при активной сделке — сначала закройте её." });
      return;
    }
    const result = await resetAccountData();
    stopTracking();
    return { ok: true, ...result };
  });

  // --- Реклассификация закрытых сделок ---
  // До 16.07.2026 баг в getOrderStatus (не распаковывался `{ order: {...} }`) приводил
  // к тому, что резервная сверка (reconcilePositionFlat) никогда не могла определить
  // FILLED-статус SL/TP и всегда помечала закрытие как "external". Этот эндпоинт
  // повторно сверяет такие сделки с BingX и чинит closeReason/результат там, где это
  // ещё возможно (пока BingX хранит данные по ордеру).

  app.post("/admin/reclassify-trades", async (request, reply) => {
    const credentials = await getBingxCredentials();
    if (!credentials) {
      reply.code(400).send({ error: "Не настроены ключи BingX" });
      return;
    }
    const result = await reclassifyExternalTrades(credentials);
    // Полная диагностика — в логи (Railway), чтобы разобраться, если сделки всё равно
    // не реклассифицировались; в ответе клиенту детали тоже есть, для отображения в админке.
    request.log.info({ reclassify: result }, "reclassify-trades: диагностика по сделкам");
    return { ok: true, ...result };
  });

  /**
   * Пересчитать дневной агрегат и блокировки за текущий торговый день
   * (после фикса недоучёта R при partial / правила +3R).
   */
  app.post("/admin/resync-daily-limits", async (request) => {
    const result = await resyncTradingDayRisk();
    request.log.info({ resync: result }, "resync-daily-limits");
    return { ok: true, ...result };
  });

  /**
   * Сделки без атрибуции SL/TP (external / manual) — для ручной пометки в админке.
   * Это закрытия, обнаруженные на BingX постфактум или сделанные кнопкой «Закрыть»,
   * а не через срабатывание наших SL/TP-ордеров.
   */
  app.get("/admin/trades/unclassified", async () => {
    return listTradesNeedingCloseReason();
  });

  app.post<{ Params: { id: string }; Body: { closeReason?: string } }>(
    "/admin/trades/:id/close-reason",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      const closeReason = request.body?.closeReason;
      if (closeReason !== "sl" && closeReason !== "tp") {
        reply.code(400).send({ error: "Укажите closeReason: 'sl' или 'tp'" });
        return;
      }
      try {
        return await setTradeCloseReasonManual(id, closeReason);
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  /**
   * История закрытых сделок + авто/эффективный столбец R для месячной статистики.
   * Ручная правка statsRrPreset не меняет карточку в Истории — только сетку на «Статистике».
   */
  app.get<{ Querystring: { limit?: string; offset?: string } }>(
    "/admin/trades/stats-rr",
    async (request) => {
      const limit = Math.min(Math.max(Number(request.query.limit) || 40, 1), 100);
      const offset = Math.max(Number(request.query.offset) || 0, 0);
      return listTradesForStatsRrAdmin({ limit, offset });
    },
  );

  /**
   * Ручной исход сделки для статистики: тейк / стоп / безубыток или null (авто).
   * Доступно для ЛЮБОЙ закрытой сделки, включая уже классифицированные биржей —
   * closeReason при этом не затирается (см. setTradeStatsOutcome).
   */
  app.post<{ Params: { id: string }; Body: { statsOutcome?: string | null } }>(
    "/admin/trades/:id/stats-outcome",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      if (!("statsOutcome" in (request.body ?? {}))) {
        reply.code(400).send({ error: "Укажите statsOutcome ('tp' | 'sl' | 'be' | null для авто)" });
        return;
      }
      const raw = request.body?.statsOutcome;
      if (raw !== null && raw !== undefined && typeof raw !== "string") {
        reply.code(400).send({ error: "statsOutcome должен быть строкой или null" });
        return;
      }
      try {
        return await setTradeStatsOutcome(id, raw ?? null);
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { statsRrPreset?: string | null } }>(
    "/admin/trades/:id/stats-rr-preset",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      if (!("statsRrPreset" in (request.body ?? {}))) {
        reply.code(400).send({ error: "Укажите statsRrPreset (пресет, 'none' или null для авто)" });
        return;
      }
      const raw = request.body?.statsRrPreset;
      if (raw !== null && raw !== undefined && typeof raw !== "string") {
        reply.code(400).send({ error: "statsRrPreset должен быть строкой или null" });
        return;
      }
      try {
        return await setTradeStatsRrPreset(id, raw ?? null);
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  /** Ручная итоговая сумма сделки в USDT — пересчитывает resultR/resultPct из неё. */
  app.post<{ Params: { id: string }; Body: { pnlUsd?: number } }>(
    "/admin/trades/:id/result",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      const pnlUsd = request.body?.pnlUsd;
      if (typeof pnlUsd !== "number" || !Number.isFinite(pnlUsd)) {
        reply.code(400).send({ error: "Укажите pnlUsd — итоговую сумму сделки в USDT (число)" });
        return;
      }
      try {
        return await setTradeResultManual(id, pnlUsd);
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  /**
   * Пересчёт resultR: fill BingX → closePrice → slPrice (если close≈entry при SL).
   * Чинит сделки, где из‑за проскальзывания в истории зависло 0 USDT.
   */
  app.post<{ Params: { id: string } }>("/admin/trades/:id/recalculate-result", async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isInteger(id)) {
      reply.code(400).send({ error: "Некорректный id" });
      return;
    }
    try {
      return await recalculateTradeResult(id);
    } catch (error) {
      if (error instanceof TradeError) {
        reply.code(error.status).send({ error: error.message });
        return;
      }
      throw error;
    }
  });

  // --- Активы ---

  app.get("/admin/assets", async () => {
    return listAssets();
  });

  app.post<{ Body: Partial<CreateAssetInput> }>("/admin/assets", async (request, reply) => {
    const symbol = normalizeSymbol(request.body?.symbol);
    const leverage = request.body?.leverage;

    if (!symbol || !isValidLeverage(leverage)) {
      reply.code(400).send({ error: `Укажите symbol и leverage (1–${MAX_LEVERAGE})` });
      return;
    }

    const asset = await createAsset({
      symbol,
      leverage,
      minStopPct: parseStopPct(request.body?.minStopPct) ?? null,
      maxStopPct: parseStopPct(request.body?.maxStopPct) ?? null,
      sortOrder: request.body?.sortOrder,
      isActive: request.body?.isActive,
    });
    await resyncMarketSymbols();
    reply.code(201);
    return asset;
  });

  app.patch<{ Params: { id: string }; Body: Partial<UpdateAssetInput> }>(
    "/admin/assets/:id",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }

      const patch: UpdateAssetInput = {};
      if (request.body?.symbol !== undefined) {
        const symbol = normalizeSymbol(request.body.symbol);
        if (!symbol) {
          reply.code(400).send({ error: "Некорректный symbol" });
          return;
        }
        patch.symbol = symbol;
      }
      if (request.body?.leverage !== undefined) {
        if (!isValidLeverage(request.body.leverage)) {
          reply.code(400).send({ error: `leverage должен быть от 1 до ${MAX_LEVERAGE}` });
          return;
        }
        patch.leverage = request.body.leverage;
      }
      if (request.body?.minStopPct !== undefined) {
        // null — осознанное «без ограничения снизу» для этого актива.
        if (request.body.minStopPct === null) {
          patch.minStopPct = null;
        } else {
          const pct = parseStopPct(request.body.minStopPct);
          if (pct === null) {
            reply
              .code(400)
              .send({ error: `minStopPct должен быть числом от ${MIN_STOP_PCT} до ${MAX_STOP_PCT} либо null` });
            return;
          }
          patch.minStopPct = pct;
        }
      }
      if (request.body?.maxStopPct !== undefined) {
        // null — осознанное «без ограничения сверху» для этого актива.
        if (request.body.maxStopPct === null) {
          patch.maxStopPct = null;
        } else {
          const pct = parseStopPct(request.body.maxStopPct);
          if (pct === null) {
            reply
              .code(400)
              .send({ error: `maxStopPct должен быть числом от ${MIN_STOP_PCT} до ${MAX_STOP_PCT} либо null` });
            return;
          }
          patch.maxStopPct = pct;
        }
      }
      if (patch.minStopPct !== undefined || patch.maxStopPct !== undefined) {
        // Минимум не больше максимума — по итоговым значениям актива, а не только по
        // присланным: можно прислать одно из двух.
        const current = (await listAssets()).find((asset) => asset.id === id);
        const min = patch.minStopPct !== undefined ? patch.minStopPct : (current?.minStopPct ?? null);
        const max = patch.maxStopPct !== undefined ? patch.maxStopPct : (current?.maxStopPct ?? null);
        if (min !== null && max !== null && min > max) {
          reply.code(400).send({ error: "Минимум расстояния до стопа не может быть больше максимума" });
          return;
        }
      }
      if (request.body?.sortOrder !== undefined) {
        patch.sortOrder = request.body.sortOrder;
      }
      if (request.body?.isActive !== undefined) {
        patch.isActive = request.body.isActive;
      }

      const updated = await updateAsset(id, patch);
      if (!updated) {
        reply.code(404).send({ error: "Актив не найден" });
        return;
      }
      await resyncMarketSymbols();
      return updated;
    },
  );

  app.delete<{ Params: { id: string } }>("/admin/assets/:id", async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isInteger(id)) {
      reply.code(400).send({ error: "Некорректный id" });
      return;
    }
    await deleteAsset(id);
    await resyncMarketSymbols();
    reply.code(204);
  });

  // --- Стартовая статистика по часам ---

  app.get("/admin/hour-baseline", async () => {
    return { entries: await listHourBaseline() };
  });

  /**
   * Замена стартовой статистики по часам (02.11.2026). Принимает либо разобранный
   * список, либо текст в том виде, в каком пользователь его помнит («11 - 16/32»).
   * Запись всегда полная: вставленный список заменяет прежний целиком, пустой — очищает.
   */
  app.put<{ Body: { text?: string; entries?: HourBaselineEntry[] } }>(
    "/admin/hour-baseline",
    async (request, reply) => {
      const body = request.body ?? {};
      let entries: HourBaselineEntry[];

      if (typeof body.text === "string") {
        const parsed = parseHourBaseline(body.text);
        if (parsed.errors.length > 0) {
          reply.code(400).send({
            error: `Не разобрал строки: ${parsed.errors.join("; ")}`,
            entries: parsed.entries,
          });
          return;
        }
        entries = parsed.entries;
      } else if (Array.isArray(body.entries)) {
        const invalid = body.entries.find(
          (entry) =>
            !Number.isInteger(entry.hour) ||
            entry.hour < 0 ||
            entry.hour > 23 ||
            !Number.isInteger(entry.total) ||
            !Number.isInteger(entry.tpCount) ||
            entry.total < 0 ||
            entry.tpCount < 0 ||
            entry.tpCount > entry.total,
        );
        if (invalid) {
          reply.code(400).send({ error: `Некорректная строка для часа ${invalid.hour}` });
          return;
        }
        entries = body.entries;
      } else {
        reply.code(400).send({ error: "Нужен text или entries" });
        return;
      }

      await replaceHourBaseline(entries);
      // Гистограмма открыта на телефоне — пусть обновится без перезагрузки.
      eventBus.emitTyped("refresh", { reason: "hour-baseline.updated" });
      return { entries: await listHourBaseline() };
    },
  );

  /**
   * Восстановление истории сделок из журнала ордеров BingX (01.11.2026, docs/DEPLOY.md).
   * Два шага намеренно: `dryRun: true` только показывает, что нашлось, и ничего не пишет.
   * История — основа всей статистики, и увидеть её до записи важнее, чем сэкономить клик.
   */
  app.post<{ Body: { days?: number; dryRun?: boolean } }>(
    "/admin/import-bingx",
    async (request, reply) => {
      const credentials = await getBingxCredentials();
      if (!credentials) {
        reply.code(400).send({ error: "Ключи BingX не настроены" });
        return;
      }
      const days = Number(request.body?.days ?? DEFAULT_IMPORT_DAYS);
      const dryRun = request.body?.dryRun !== false;
      try {
        return dryRun
          ? { ...(await previewBingxImport(credentials, days)), imported: 0 }
          : await runBingxImport(credentials, days);
      } catch (error) {
        if (error instanceof BingXApiError) {
          reply.code(EXCHANGE_ERROR_STATUS).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  // --- Риск-план: текущее состояние (уровень и накопленный R) ---

  app.get("/admin/risk-state", async () => {
    const state = await getOrCreateRiskState();
    return {
      currentLevel: state.currentLevel,
      accumulatedR: Number(state.accumulatedR),
    };
  });

  /**
   * Ручная установка уровня и прогресса (01.11.2026). Нужна была при переезде с Railway:
   * база осталась у заблокированного хостинга, новая поднялась пустой — и риск считался
   * от первого уровня. Обычный путь прогресса (applyTradeResult при закрытии сделки)
   * этим не затрагивается: здесь разовая правка состояния, а не второй механизм.
   */
  app.put<{ Body: { currentLevel?: number; accumulatedR?: number } }>(
    "/admin/risk-state",
    async (request, reply) => {
      const { currentLevel, accumulatedR } = request.body ?? {};
      const input = { currentLevel: Number(currentLevel), accumulatedR: Number(accumulatedR) };
      const levels = await listRiskLevelDefs();
      const error = validateManualRiskState(input, levels);
      if (error) {
        reply.code(400).send({ error });
        return;
      }
      const state = await getOrCreateRiskState();
      const updated = await updateRiskState(state.id, toRiskState(input));
      if (!updated) {
        reply.code(500).send({ error: "Не удалось обновить состояние риск-плана" });
        return;
      }
      // Дашборд открыт на телефоне — пусть подхватит новый уровень без перезагрузки.
      eventBus.emitTyped("refresh", { reason: "risk-state.updated" });
      return { currentLevel: updated.currentLevel, accumulatedR: Number(updated.accumulatedR) };
    },
  );

  // --- Риск-план: лестница уровней ---

  app.get("/admin/risk-levels", async () => {
    return listRiskLevels();
  });

  app.patch<{ Params: { level: string }; Body: { riskUsd?: number; requiredR?: number } }>(
    "/admin/risk-levels/:level",
    async (request, reply) => {
      const level = Number(request.params.level);
      if (!Number.isInteger(level)) {
        reply.code(400).send({ error: "Некорректный level" });
        return;
      }

      const { riskUsd, requiredR } = request.body ?? {};
      if (riskUsd !== undefined && !(typeof riskUsd === "number" && riskUsd > 0)) {
        reply.code(400).send({ error: "riskUsd должен быть больше нуля" });
        return;
      }
      if (requiredR !== undefined && !(typeof requiredR === "number" && requiredR > 0)) {
        reply.code(400).send({ error: "requiredR должен быть больше нуля" });
        return;
      }

      const updated = await updateRiskLevel(level, { riskUsd, requiredR });
      if (!updated) {
        reply.code(404).send({ error: "Уровень не найден" });
        return;
      }
      return updated;
    },
  );

  // --- Риск-план: параметры (кулдаун, дневные лимиты, час сброса) ---

  app.get("/admin/risk-settings", async () => {
    return getRiskSettings();
  });

  app.put<{ Body: Partial<RiskSettings> }>("/admin/risk-settings", async (request, reply) => {
    const body = request.body ?? {};
    const patch: Partial<RiskSettings> = {};

    if (body.cooldownMinutes !== undefined) {
      if (!(Number.isFinite(body.cooldownMinutes) && body.cooldownMinutes >= 0)) {
        reply.code(400).send({ error: "cooldownMinutes должен быть ≥ 0" });
        return;
      }
      patch.cooldownMinutes = body.cooldownMinutes;
    }
    if (body.dailyLossLimitR !== undefined) {
      if (!(Number.isFinite(body.dailyLossLimitR) && body.dailyLossLimitR < 0)) {
        reply.code(400).send({ error: "dailyLossLimitR должен быть отрицательным" });
        return;
      }
      patch.dailyLossLimitR = body.dailyLossLimitR;
    }
    if (body.dailyProfitLimitR !== undefined) {
      if (!(Number.isFinite(body.dailyProfitLimitR) && body.dailyProfitLimitR > 0)) {
        reply.code(400).send({ error: "dailyProfitLimitR должен быть положительным" });
        return;
      }
      patch.dailyProfitLimitR = body.dailyProfitLimitR;
    }
    if (body.resetHour !== undefined) {
      if (!(Number.isInteger(body.resetHour) && body.resetHour >= 0 && body.resetHour <= 23)) {
        reply.code(400).send({ error: "resetHour должен быть от 0 до 23" });
        return;
      }
      patch.resetHour = body.resetHour;
    }
    if (body.tzOffsetMinutes !== undefined) {
      if (!(Number.isInteger(body.tzOffsetMinutes) && body.tzOffsetMinutes >= -720 && body.tzOffsetMinutes <= 840)) {
        reply.code(400).send({ error: "tzOffsetMinutes вне допустимого диапазона" });
        return;
      }
      patch.tzOffsetMinutes = body.tzOffsetMinutes;
    }
    if (body.stopDistanceCheckEnabled !== undefined) {
      if (typeof body.stopDistanceCheckEnabled !== "boolean") {
        reply.code(400).send({ error: "stopDistanceCheckEnabled должен быть true или false" });
        return;
      }
      patch.stopDistanceCheckEnabled = body.stopDistanceCheckEnabled;
    }
    for (const key of ["minStopDistancePct", "maxStopDistancePct"] as const) {
      const value = body[key];
      if (value === undefined) continue;
      // null — осознанное «без ограничения», поэтому отдельная ветка, а не провал в число.
      if (value === null) {
        patch[key] = null;
        continue;
      }
      if (!(Number.isFinite(value) && value >= 0.01 && value <= 100)) {
        reply.code(400).send({ error: `${key} должен быть числом от 0.01 до 100 либо null` });
        return;
      }
      patch[key] = value;
    }
    // Границы проверяем ПОСЛЕ слияния с текущими: патч может менять только одну из них,
    // и «минимум больше максимума» получилось бы незаметно, из двух корректных запросов.
    const current = await getRiskSettings();
    const merged = { ...current, ...patch };
    if (
      merged.minStopDistancePct !== null &&
      merged.maxStopDistancePct !== null &&
      merged.minStopDistancePct > merged.maxStopDistancePct
    ) {
      reply.code(400).send({ error: "Минимум не может быть больше максимума" });
      return;
    }
    return setRiskSettings(patch);
  });

  // --- Корректировки баланса (пополнения/выводы, не связанные с результатом торговли) ---
  // Нужны для восстановления % к депозиту за прошлые месяцы "в обратную сторону" от
  // текущего баланса (см. history/monthlyStats.ts) — без них любое пополнение/вывод
  // искажало бы % за все месяцы до этой операции.

  app.get("/admin/equity-adjustments", async () => {
    return listEquityAdjustments();
  });

  app.post<{ Body: { date?: string; amountUsd?: number; note?: string } }>(
    "/admin/equity-adjustments",
    async (request, reply) => {
      const { date, amountUsd, note } = request.body ?? {};
      if (!isValidDateKey(date)) {
        reply.code(400).send({ error: "Укажите дату в формате YYYY-MM-DD" });
        return;
      }
      if (!(typeof amountUsd === "number" && Number.isFinite(amountUsd) && amountUsd !== 0)) {
        reply.code(400).send({ error: "Укажите сумму (положительная — пополнение, отрицательная — вывод)" });
        return;
      }
      const created = await createEquityAdjustment({ date, amountUsd, note: note?.trim() || null });
      reply.code(201);
      return created;
    },
  );

  app.delete<{ Params: { id: string } }>("/admin/equity-adjustments/:id", async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isInteger(id)) {
      reply.code(400).send({ error: "Некорректный id" });
      return;
    }
    await deleteEquityAdjustment(id);
    reply.code(204);
  });
}
