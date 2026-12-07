import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { requireAuth } from "./plugins/auth-guard.js";
import {
  openTrade,
  setTakeProfit,
  closeTrade,
  changeTakeProfitPreset,
  closePartialToBreakeven,
  getActiveTradeView,
  TradeError,
} from "../trades/service.js";
import type { TradeSide } from "../trades/math.js";
import {
  getTradeById,
  listAllClosedTrades,
  listClosedTrades,
  listClosedTradesBetween,
  updateTrade,
  type Trade,
} from "../db/repositories/trades.js";
import { getBingxCredentials, getRiskSettings } from "../db/repositories/settings.js";
import { getIncomeHistory, type BingXCredentials, type BingXIncomeRecord } from "../bingx/client.js";
import {
  matchIncomeToTrades,
  matchTradeNetPnl,
  summarizeIncome,
  type IncomeSummary,
} from "../history/incomeSummary.js";
import { localMonthUtcRange } from "../history/monthlyStats.js";
import { getLocalHour } from "../risk/tradingDay.js";
import { resolveStatsResultR, resolveTradeOutcome, type TradeOutcome } from "../history/outcome.js";

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 200;

function isTradeSide(value: unknown): value is TradeSide {
  return value === "long" || value === "short";
}

/**
 * Строка истории + фактический исход и фактический R сделки для UI.
 *
 * `statsResultR` — тот же R, что идёт во всю статистику (с учётом ручного столбца R из
 * админки). Считает сервер, чтобы карточка в Истории и цифры в отчётах не могли разойтись.
 */
function withOutcome(trade: Trade): Trade & { outcome: TradeOutcome; statsResultR: number | null } {
  const resultR = trade.resultR !== null ? Number(trade.resultR) : null;
  const outcome = resolveTradeOutcome(
    {
      closeReason: trade.closeReason,
      entryPrice: trade.entryPrice !== null ? Number(trade.entryPrice) : null,
      slPrice: trade.slPrice !== null ? Number(trade.slPrice) : null,
      side: trade.side,
      statsOutcome: trade.statsOutcome,
      intuitiveOutcome: trade.intuitiveOutcome,
    },
    resultR ?? 0,
  );
  return {
    ...trade,
    outcome,
    statsResultR: resolveStatsResultR(
      {
        statsRrPreset: trade.statsRrPreset,
        resultR,
        closeReason: trade.closeReason,
        statsOutcome: trade.statsOutcome,
        intuitiveOutcome: trade.intuitiveOutcome,
      },
      outcome,
    ),
  };
}

/**
 * До 1000 записей за запрос у BingX — догружаем страницами по time (кап — 8 страниц).
 * `complete: false` — упёрлись в кап, часть записей не получена: на таком журнале нельзя
 * восстанавливать баланс на границу месяца.
 */
async function listIncomeForRange(
  credentials: BingXCredentials,
  fromMs: number,
  toMs: number,
): Promise<{ records: BingXIncomeRecord[]; complete: boolean }> {
  const PAGE_LIMIT = 1000;
  const MAX_PAGES = 8;
  const all: BingXIncomeRecord[] = [];
  let startTime = fromMs;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const batch = await getIncomeHistory(credentials, { startTime, endTime: toMs, limit: PAGE_LIMIT });
    all.push(...batch);
    if (batch.length < PAGE_LIMIT) return { records: all, complete: true };
    const lastTime = Math.max(...batch.map((record) => record.time));
    if (!(lastTime >= startTime)) return { records: all, complete: true };
    startTime = lastTime + 1;
  }
  return { records: all, complete: false };
}

/**
 * Запас по краям запрашиваемого окна: `matchIncomeToTrades` сопоставляет записи с
 * буфером (минута до открытия, пять минут после закрытия), и без запаса запись о
 * закрытии последней сделки страницы просто не попала бы в выборку.
 */
const INCOME_RANGE_PADDING_MS = 5 * 60_000;

/**
 * Реализованная П/У биржи по каждой сделке страницы — ФАКТ из журнала BingX
 * (`user/income`): реализованный PnL ПЛЮС комиссии, funding и прочие начисления за
 * время жизни сделки, без переводов (`matchTradeNetPnl`). Просьба пользователя от
 * 16.10.2026: видеть на карточке не только наш расчёт, но и полную сумму биржи —
 * одного PnL закрытия мало, комиссии входа и выхода его заметно съедают.
 *
 * Best-effort: нет ключей, журнал пуст (кончилась глубина хранения BingX) или
 * пагинация упёрлась в кап — возвращаем `null` у всех сделок, и карточка просто не
 * показывает строку. Врать половиной данных нельзя: `complete: false` означает, что
 * часть записей не получена, и сумма по сделке вышла бы заниженной.
 *
 * Окно запроса — от открытия самой ранней до закрытия самой поздней сделки СТРАНИЦЫ
 * (20 штук). Поэтому запрос не растёт с глубиной истории: плотный участок — это
 * недавние сделки на узком окне, а редкий — широкое окно, но мало записей в нём.
 */
async function attachExchangePnl<T extends Trade>(
  rows: T[],
  log: FastifyBaseLogger,
): Promise<(T & { exchangePnlUsd: number | null })[]> {
  const blank = rows.map((row) => ({ ...row, exchangePnlUsd: null as number | null }));
  const closed = rows.filter((row) => row.closedAt !== null);
  if (closed.length === 0) return blank;

  try {
    const credentials = await getBingxCredentials();
    if (!credentials) return blank;

    const fromMs =
      Math.min(...closed.map((row) => row.openedAt.getTime())) - INCOME_RANGE_PADDING_MS;
    const toMs =
      Math.max(...closed.map((row) => row.closedAt!.getTime())) + INCOME_RANGE_PADDING_MS;

    const { records, complete } = await listIncomeForRange(credentials, fromMs, toMs);
    if (records.length === 0 || !complete) return blank;

    const netByTradeId = matchTradeNetPnl(records, closed);
    return rows.map((row) => ({ ...row, exchangePnlUsd: netByTradeId.get(row.id) ?? null }));
  } catch (error) {
    log.warn({ err: error }, "не удалось получить реализованную П/У BingX для истории");
    return blank;
  }
}

/**
 * Страница истории, с фильтром по часу ОТКРЫТИЯ или без него.
 *
 * Фильтр приходит с гистограммы часов на вкладке «Сделки» (клик по часу — просьба
 * пользователя от 23.09.2026). Фильтруем в JS той же функцией `getLocalHour`, которой
 * считается сама гистограмма (history/insights.ts), а не выражением в SQL: так список и
 * подсказка не могут разойтись в принципе — иначе подсказка показывала бы «4/5», а в
 * списке оказалось бы другое число.
 *
 * Именно час ОТКРЫТИЯ: список отсортирован по закрытию, но группировка в подсказке — по
 * открытию, и фильтр обязан совпадать с ней.
 *
 * Читать всю историю на фильтрованный запрос не жалко: выборка личная и небольшая, а
 * `/api/stats` делает ровно то же самое на каждый заход на экран.
 */
async function listClosedTradesPage(
  limit: number,
  offset: number,
  hour: number | null,
  /** true — только сделки с интуитивным вмешательством (закрытые не по тейку/стопу). */
  intuitive: boolean,
): Promise<{ trades: Trade[]; total: number; sumPositiveR?: number; sumNegativeR?: number }> {
  if (hour === null && !intuitive) {
    return listClosedTrades({ limit, offset });
  }

  const { tzOffsetMinutes } = await getRiskSettings();
  const matching = (await listAllClosedTrades())
    .filter((trade) => hour === null || getLocalHour(trade.openedAt, tzOffsetMinutes) === hour)
    // «Интуитивное вмешательство» — сделка закрыта мимо своих SL/TP (вручную на бирже или
    // кнопкой), ещё до того как дошла до них: closeReason manual/external, не sl/tp.
    .filter((trade) => !intuitive || isIntuitiveTrade(trade))
    // Тот же порядок, что у нефильтрованного списка: сначала недавно закрытые.
    .sort((a, b) => (b.closedAt?.getTime() ?? 0) - (a.closedAt?.getTime() ?? 0));

  // Сводка «+R / −R» по ВСЕЙ выборке часа, а не по текущей странице: она стоит рядом с
  // числом сделок, и считать её по 20 загруженным значило бы показывать цифру, которая
  // меняется от нажатия «Показать ещё». R берётся тот же (statsResultR), что подписан на
  // карточках ниже и в месячной статистике, — разойтись они не могут.
  let sumPositiveR = 0;
  let sumNegativeR = 0;
  for (const trade of matching) {
    const r = withOutcome(trade).statsResultR;
    if (r === null) continue;
    if (r > 0) sumPositiveR += r;
    else if (r < 0) sumNegativeR += r;
  }

  return {
    trades: matching.slice(offset, offset + limit),
    total: matching.length,
    sumPositiveR,
    sumNegativeR,
  };
}

/** Сделка с интуитивным вмешательством: закрыта не её собственным SL/TP. */
function isIntuitiveTrade(trade: Pick<Trade, "closeReason">): boolean {
  return trade.closeReason !== "sl" && trade.closeReason !== "tp";
}

export async function registerTradeRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);

  app.get("/trades/active", async () => {
    return getActiveTradeView();
  });

  app.get<{ Querystring: { limit?: string; offset?: string; hour?: string; intuitive?: string } }>(
    "/trades",
    async (request, reply) => {
      const limit = Math.min(
        Math.max(Number(request.query.limit) || DEFAULT_HISTORY_LIMIT, 1),
        MAX_HISTORY_LIMIT,
      );
      const offset = Math.max(Number(request.query.offset) || 0, 0);

      const rawHour = request.query.hour;
      let hour: number | null = null;
      if (rawHour !== undefined && rawHour !== "") {
        hour = Number(rawHour);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
          reply.code(400).send({ error: "hour должен быть целым от 0 до 23" });
          return;
        }
      }

      const intuitive = request.query.intuitive === "1" || request.query.intuitive === "true";

      const page = await listClosedTradesPage(limit, offset, hour, intuitive);
      // Исход считает сервер (history/outcome.ts), а не клиент: та же трактовка, что в
      // статистике и дневных лимитах — иначе подпись в истории разошлась бы с цифрами.
      const trades = await attachExchangePnl(page.trades.map(withOutcome), request.log);
      return { ...page, trades };
    },
  );

  // Все сделки одного локального месяца (детализация карточки в «Статистике»). Границы
  // месяца — те же, что у группировки monthlyStats (localMonthUtcRange), иначе сделка
  // на стыке месяцев попала бы в карточку одного месяца, а в список — другого.
  // Дополнительно — ФАКТ начислений BingX за месяц (комиссии/funding/переводы/PnL)
  // для сверки, best-effort: без него детализация работает, exchange = null.
  app.get<{ Querystring: { year?: string; month?: string } }>(
    "/trades/month",
    async (request, reply) => {
      const year = Number(request.query.year);
      const month = Number(request.query.month);
      if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
        reply.code(400).send({ error: "Укажите year и month (1–12)" });
        return;
      }
      const { tzOffsetMinutes } = await getRiskSettings();
      const { from, to } = localMonthUtcRange(year, month, tzOffsetMinutes);
      const rows = await listClosedTradesBetween(from, to);

      // ВАЖНО (урок от 30.08.2026): восстанавливать балансы границ месяца из журнала
      // user/income НЕЛЬЗЯ — журнал не содержит переводов (пополнения/выводы невидимы),
      // и при откате назад все внесённые с тех пор деньги приписываются прошлому
      // (июльская граница показала 733 USDT при реальном старте в разы меньше).
      // Журнал — источник только ТОРГОВОГО результата месяца (PnL/комиссии/funding);
      // границы депозита — по дневным снимкам (см. history/monthlyStats.ts).
      let exchange: (IncomeSummary & { unmatchedPnlUsd: number; unmatchedCount: number }) | null =
        null;
      let netPnlByTradeId = new Map<number, number>();
      try {
        const credentials = await getBingxCredentials();
        if (credentials) {
          const { records, complete } = await listIncomeForRange(
            credentials,
            from.getTime(),
            to.getTime(),
          );
          const summary = summarizeIncome(records);
          // Пустой или неполный (кап пагинации) журнал — не показываем, чтобы не врать:
          // пустота при наличии сделок означает конец глубины хранения BingX.
          if (summary.recordCount > 0 && complete) {
            const matched = matchIncomeToTrades(records, rows);
            // Для карточек сделок — ПОЛНАЯ П/У (с комиссиями и funding), тем же
            // определением, что и в истории: TradeRow один на оба экрана, и разные
            // числа в нём означали бы, что одно из них врёт. Диагностика «сколько PnL
            // не легло ни на одну сделку» ниже остаётся по чистому PnL.
            netPnlByTradeId = matchTradeNetPnl(records, rows);
            exchange = {
              ...summary,
              unmatchedPnlUsd: matched.unmatchedPnlUsd,
              unmatchedCount: matched.unmatchedCount,
            };
          }
        }
      } catch (error) {
        request.log.warn({ err: error }, "не удалось получить начисления BingX за месяц");
      }

      // exchangePnlUsd на каждой сделке — факт биржи против нашей суммы: видно, какие
      // именно сделки записаны неверно (их чинит «Пересчитать» в админке).
      const trades = rows.map((row) => ({
        ...withOutcome(row),
        exchangePnlUsd: netPnlByTradeId.get(row.id) ?? null,
      }));

      return { trades, exchange };
    },
  );

  app.post<{ Body: { symbol?: string; side?: string; quantity?: number; slPrice?: number } }>(
    "/trades",
    async (request, reply) => {
      const { symbol, side, quantity, slPrice } = request.body ?? {};

      if (!symbol || !isTradeSide(side) || typeof quantity !== "number" || typeof slPrice !== "number") {
        reply.code(400).send({ error: "Укажите symbol, side ('long'|'short'), quantity и slPrice" });
        return;
      }

      try {
        const result = await openTrade({ symbol, side, quantity, slPrice });
        reply.code(201);
        return result;
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  app.post<{
    Params: { id: string };
    Body: { tpPrice?: number; rrPreset?: string; partialTpPrice?: number };
  }>(
    "/trades/:id/takeprofit",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }

      try {
        return await setTakeProfit(id, request.body ?? {});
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
   * Отметка «как закрылась бы сделка, если её не трогать» — для сделок с интуитивным
   * вмешательством. С 22.11.2026 учитывается в статистике как исход — винрейт часов,
   * месяцы, журнал (просьба пользователя: «чтобы в статистике часов правильно
   * посчиталось»; при создании фичи утром того же дня была только заметкой). Правила
   * риск-движка не трогает — они считают фактические стопы/тейки (см. history/outcome.ts,
   * intuitiveOutcome); переразметка в админке (reclassify) по-прежнему главнее и шире.
   */
  app.patch<{ Params: { id: string }; Body: { intuitiveOutcome?: "tp" | "sl" | null } }>(
    "/trades/:id/intuitive-outcome",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      const value = request.body?.intuitiveOutcome;
      if (value !== "tp" && value !== "sl" && value !== null) {
        reply.code(400).send({ error: "intuitiveOutcome должен быть 'tp', 'sl' или null" });
        return;
      }
      const trade = await getTradeById(id);
      if (!trade || trade.status !== "closed") {
        reply.code(404).send({ error: "Закрытая сделка не найдена" });
        return;
      }
      if (!isIntuitiveTrade(trade)) {
        reply
          .code(400)
          .send({ error: "Отметка доступна только для сделок, закрытых не по своему тейку/стопу" });
        return;
      }
      const updated = await updateTrade(id, { intuitiveOutcome: value });
      if (!updated) {
        reply.code(404).send({ error: "Сделка не найдена" });
        return;
      }
      return withOutcome(updated);
    },
  );

  /**
   * Быстрая смена цели у открытой сделки: 1R / 2R / 3R (просьба пользователя от
   * 08.12.2026 — кнопки в карточке рядом с закрытиями). В отличие от PATCH /tp, который
   * ставит цель один раз, здесь тейк заменяется: старый ордер снимается, новый встаёт на
   * тот же объём.
   */
  app.patch<{ Params: { id: string }; Body: { rrPreset?: string } }>(
    "/trades/:id/tp-preset",
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isInteger(id)) {
        reply.code(400).send({ error: "Некорректный id" });
        return;
      }
      const rrPreset = request.body?.rrPreset;
      if (typeof rrPreset !== "string" || rrPreset === "") {
        reply.code(400).send({ error: "Укажите rrPreset" });
        return;
      }
      try {
        return await changeTakeProfitPreset(id, rrPreset);
      } catch (error) {
        if (error instanceof TradeError) {
          reply.code(error.status).send({ error: error.message });
          return;
        }
        throw error;
      }
    },
  );

  // «Закрыть 70% по рынку и стоп на Б/У» — частичная фиксация рыночным ордером.
  app.post<{ Params: { id: string } }>("/trades/:id/close-partial", async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isInteger(id)) {
      reply.code(400).send({ error: "Некорректный id" });
      return;
    }
    try {
      return await closePartialToBreakeven(id);
    } catch (error) {
      if (error instanceof TradeError) {
        reply.code(error.status).send({ error: error.message });
        return;
      }
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>("/trades/:id/close", async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isInteger(id)) {
      reply.code(400).send({ error: "Некорректный id" });
      return;
    }

    try {
      return await closeTrade(id);
    } catch (error) {
      if (error instanceof TradeError) {
        reply.code(error.status).send({ error: error.message });
        return;
      }
      throw error;
    }
  });
}
