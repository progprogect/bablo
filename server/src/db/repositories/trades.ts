import type { EntryAssessment } from "../../risk/entryAssessment.js";
import { and, count, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { orderIdLookupKeys } from "../../bingx/orderId.js";
import { getDb } from "../client.js";
import { riskLocks, trades } from "../schema.js";
import type { Block } from "../../risk/limits.js";
import type { TradeSide } from "../../trades/math.js";

export type Trade = typeof trades.$inferSelect;

export async function getActiveTrade(): Promise<Trade | null> {
  const db = getDb();
  const [row] = await db.select().from(trades).where(eq(trades.status, "active")).limit(1);
  return row ?? null;
}

export async function getTradeById(id: number): Promise<Trade | null> {
  const db = getDb();
  const [row] = await db.select().from(trades).where(eq(trades.id, id)).limit(1);
  return row ?? null;
}

export type CreateTradeInput = {
  entryAssessment: EntryAssessment;
  symbol: string;
  side: TradeSide;
  quantity: number;
  leverage: number;
  entryPrice: number;
  slPrice: number;
  riskUsd: number;
  bingxOrderIds: Record<string, string | number>;
};

export async function createTrade(input: CreateTradeInput): Promise<Trade> {
  const db = getDb();
  const [created] = await db
    .insert(trades)
    .values({
      entryAssessment: input.entryAssessment,
      symbol: input.symbol,
      side: input.side,
      status: "active",
      quantity: String(input.quantity),
      leverage: input.leverage,
      entryPrice: String(input.entryPrice),
      slPrice: String(input.slPrice),
      riskUsd: String(input.riskUsd),
      bingxOrderIds: input.bingxOrderIds,
    })
    .returning();
  if (!created) {
    throw new Error("Не удалось создать сделку");
  }
  return created;
}

/**
 * Сделка, восстановленная из журнала ордеров BingX (history/bingxImport.ts). Пишется
 * сразу ЗАКРЫТОЙ и со своими openedAt/closedAt — в отличие от createTrade, который
 * заводит активную сделку «сейчас». Поля плана (tpPrice, rrPreset) остаются пустыми:
 * биржа их не помнит, и выдумывать их нельзя.
 */
export type ImportedTradeInput = {
  symbol: string;
  side: TradeSide;
  quantity: number;
  leverage: number;
  entryPrice: number;
  slPrice: number | null;
  riskUsd: number | null;
  openedAt: Date;
  closedAt: Date;
  closeReason: string;
  closePrice: number;
  resultR: number | null;
  resultPct: number | null;
  bingxOrderIds: Record<string, unknown>;
};

export async function insertImportedTrade(input: ImportedTradeInput): Promise<Trade> {
  const db = getDb();
  const [created] = await db
    .insert(trades)
    .values({
      symbol: input.symbol,
      side: input.side,
      status: "closed",
      quantity: String(input.quantity),
      leverage: input.leverage,
      entryPrice: String(input.entryPrice),
      slPrice: input.slPrice !== null ? String(input.slPrice) : null,
      riskUsd: input.riskUsd !== null ? String(input.riskUsd) : null,
      openedAt: input.openedAt,
      closedAt: input.closedAt,
      closeReason: input.closeReason,
      closePrice: String(input.closePrice),
      resultR: input.resultR !== null ? String(input.resultR) : null,
      resultPct: input.resultPct !== null ? String(input.resultPct) : null,
      bingxOrderIds: input.bingxOrderIds,
    })
    .returning();
  if (!created) {
    throw new Error("Не удалось записать импортированную сделку");
  }
  return created;
}

/**
 * Все идентификаторы ордеров BingX, уже известные базе (и у активных сделок, и у
 * закрытых). Импорт пропускает сделку, чей ордер входа здесь есть, — иначе повторный
 * запуск задвоил бы историю.
 */
export async function listKnownBingxOrderIds(): Promise<Set<string>> {
  const db = getDb();
  const rows = await db.select({ ids: trades.bingxOrderIds }).from(trades);
  const known = new Set<string>();
  for (const row of rows) {
    collectOrderIds(row.ids, known);
  }
  return known;
}

/** orderId лежат и плоско ({entry: 1}), и списками ({entry: [1,2]}) — забираем все. */
function collectOrderIds(value: unknown, into: Set<string>): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectOrderIds(item, into);
    return;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key !== "slType") collectOrderIds(item, into);
    }
    return;
  }
  if (typeof value === "string" || typeof value === "number") {
    // И точная форма, и округлённая (bingx/orderId.ts): старые id лежат округлёнными, а
    // импорт приносит точные — без второй формы повторный импорт задвоил бы историю.
    for (const key of orderIdLookupKeys(value)) into.add(key);
  }
}

export type UpdateTradeInput = Partial<{
  tpPrice: number;
  /** План входа: пишется один раз вместе с первым tpPrice, потом не трогается. */
  tpPriceInitial: number;
  slPrice: number;
  riskUsd: number;
  rrPreset: string;
  partialTpPrice: number | null;
  partialTpPercent: number | null;
  partialTpQuantity: number | null;
  partialTpFilledAt: Date | null;
  partialTpFillPrice: number | null;
  nightTpAppliedAt: Date;
  /** Прогресс трейлинг-лестницы SL (trades/trailingSl.ts): triggerR применённого уровня. */
  trailSlAppliedR: number | null;
  /** null — сбросить на авто; "none" — не в сетке; иначе RR_PRESETS. */
  statsRrPreset: string | null;
  /** Ручной исход для статистики: null — авто; иначе "tp" | "sl" | "be". */
  statsOutcome: string | null;
  /** «Как закрылась бы, если не трогать» — заметка для интуитивных сделок: "tp" | "sl" | null. */
  intuitiveOutcome: "tp" | "sl" | null;
  bingxOrderIds: Record<string, string | number>;
  status: "active" | "closed";
  closedAt: Date;
  closeReason: string;
  closePrice: number;
  resultR: number;
  resultPct: number;
}>;

export async function updateTrade(id: number, input: UpdateTradeInput): Promise<Trade | null> {
  const db = getDb();
  const patch: Record<string, unknown> = {};
  if (input.tpPrice !== undefined) patch.tpPrice = String(input.tpPrice);
  if (input.tpPriceInitial !== undefined) patch.tpPriceInitial = String(input.tpPriceInitial);
  if (input.slPrice !== undefined) patch.slPrice = String(input.slPrice);
  if (input.riskUsd !== undefined) patch.riskUsd = String(input.riskUsd);
  if (input.rrPreset !== undefined) patch.rrPreset = input.rrPreset;
  if (input.partialTpPrice !== undefined) {
    patch.partialTpPrice = input.partialTpPrice === null ? null : String(input.partialTpPrice);
  }
  if (input.partialTpPercent !== undefined) {
    patch.partialTpPercent = input.partialTpPercent === null ? null : String(input.partialTpPercent);
  }
  if (input.partialTpQuantity !== undefined) {
    patch.partialTpQuantity =
      input.partialTpQuantity === null ? null : String(input.partialTpQuantity);
  }
  if (input.partialTpFilledAt !== undefined) patch.partialTpFilledAt = input.partialTpFilledAt;
  if (input.partialTpFillPrice !== undefined) {
    patch.partialTpFillPrice =
      input.partialTpFillPrice === null ? null : String(input.partialTpFillPrice);
  }
  if (input.nightTpAppliedAt !== undefined) patch.nightTpAppliedAt = input.nightTpAppliedAt;
  if (input.trailSlAppliedR !== undefined) patch.trailSlAppliedR = input.trailSlAppliedR === null ? null : String(input.trailSlAppliedR);
  if (input.statsRrPreset !== undefined) patch.statsRrPreset = input.statsRrPreset;
  if (input.statsOutcome !== undefined) patch.statsOutcome = input.statsOutcome;
  if (input.intuitiveOutcome !== undefined) patch.intuitiveOutcome = input.intuitiveOutcome;
  if (input.bingxOrderIds !== undefined) patch.bingxOrderIds = input.bingxOrderIds;
  if (input.status !== undefined) patch.status = input.status;
  if (input.closedAt !== undefined) patch.closedAt = input.closedAt;
  if (input.closeReason !== undefined) patch.closeReason = input.closeReason;
  if (input.closePrice !== undefined) patch.closePrice = String(input.closePrice);
  if (input.resultR !== undefined) patch.resultR = String(input.resultR);
  if (input.resultPct !== undefined) patch.resultPct = String(input.resultPct);

  // Пустой patch — выше забыт перенос поля из UpdateTradeInput: ровно так 22.11.2026
  // падала 500-кой кнопка «редактировать» у интуитивных сделок (intuitiveOutcome был в
  // типе, но не переносился, и drizzle кидал «No values to set»). Понятная ошибка в лог
  // вместо загадочной.
  if (Object.keys(patch).length === 0) {
    throw new Error(
      `updateTrade: ни одно поле не перенесено в patch (вход: ${Object.keys(input).join(", ")})`,
    );
  }

  const [updated] = await db.update(trades).set(patch).where(eq(trades.id, id)).returning();
  return updated ?? null;
}

export type CloseTradeInput = {
  intervention: Block | null;
  closedAt: Date;
  closeReason: string;
  closePrice: number;
  resultR: number;
  resultPct: number;
};

/**
 * Атомарно закрывает сделку, только если она ещё "active" (условие в самом WHERE).
 * Нужно, потому что закрытие теперь может прийти из двух независимых источников —
 * ручная кнопка и авто-детект по WS (Этап 4) — и они могут сработать почти одновременно.
 * Если строка не обновилась (null), значит сделку уже закрыл кто-то другой — статистику
 * по ней трогать повторно не нужно.
 */
export async function closeTradeIfActive(id: number, input: CloseTradeInput): Promise<Trade | null> {
  // Вмешательство и закрытие видны одновременно, даже если пересчёт лимитов упадёт.
  return getDb().transaction(async (tx) => {
    const [updated] = await tx
      .update(trades)
      .set({
        status: "closed",
        closedAt: input.closedAt,
        closeReason: input.closeReason,
        closePrice: String(input.closePrice),
        resultR: String(input.resultR),
        resultPct: String(input.resultPct),
      })
      .where(and(eq(trades.id, id), eq(trades.status, "active")))
      .returning();
    if (updated && input.intervention) {
      await tx.insert(riskLocks).values(input.intervention);
    }
    return updated ?? null;
  });
}

/**
 * Обновляет MFE (лучшая цена в пользу сделки) и флаг пересечения безубытка (Этап 7).
 * Вызывается трекером активной сделки на каждое значимое изменение — не на каждый
 * тик цены, поэтому лишней нагрузки на БД не создаёт.
 */
export async function updateTradeTracking(
  id: number,
  input: { mfePrice: number; beCrossed: boolean },
): Promise<void> {
  const db = getDb();
  await db
    .update(trades)
    .set({ mfePrice: String(input.mfePrice), beCrossed: input.beCrossed })
    .where(eq(trades.id, id));
}

export type PagedTrades = { trades: Trade[]; total: number };

/** История — закрытые сделки, сначала новые. Пагинация минимальная (limit/offset), см. Этап 5. */
export async function listClosedTrades(options: { limit: number; offset: number }): Promise<PagedTrades> {
  const db = getDb();
  const [rows, [totalRow]] = await Promise.all([
    db
      .select()
      .from(trades)
      .where(eq(trades.status, "closed"))
      .orderBy(desc(trades.closedAt))
      .limit(options.limit)
      .offset(options.offset),
    db.select({ value: count() }).from(trades).where(eq(trades.status, "closed")),
  ]);
  return { trades: rows, total: totalRow?.value ?? 0 };
}

/** Закрытые сделки с closedAt в [from, to), сначала новые — детализация месяца в статистике. */
export async function listClosedTradesBetween(from: Date, to: Date): Promise<Trade[]> {
  const db = getDb();
  return db
    .select()
    .from(trades)
    .where(and(eq(trades.status, "closed"), gte(trades.closedAt, from), lt(trades.closedAt, to)))
    .orderBy(desc(trades.closedAt));
}

/**
 * Последняя закрытая сделка (по времени закрытия) — «предыдущая сделка» для правила
 * «после стопа цель не дальше 1/2» (docs/RISK_ENGINE.md, правило #11).
 */
export async function getLastClosedTrade(): Promise<Trade | null> {
  const db = getDb();
  const [row] = await db
    .select()
    .from(trades)
    .where(eq(trades.status, "closed"))
    .orderBy(desc(trades.closedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Все закрытые сделки без пагинации — для инсайтов и месячной статистики
 * (history/insights.ts, history/monthlyStats.ts). Небольшой объём данных у одного
 * пользователя, разовый запрос по событию (загрузка вкладки статистики) — не поллинг.
 */
export async function listAllClosedTrades(): Promise<Trade[]> {
  const db = getDb();
  return db.select().from(trades).where(eq(trades.status, "closed"));
}

/**
 * Закрытые сделки с closeReason "external" — то есть которые не удалось точно
 * атрибутировать к SL/TP в момент закрытия (см. reconcile.ts). Используется
 * реклассификацией (trades/reclassify.ts) для повторной сверки по сохранённым
 * bingxOrderIds — баг getOrderStatus (см. docs/ROADMAP.md, 16.07.2026) до фикса
 * приводил к тому, что вообще все закрытия попадали в эту ветку.
 */
export async function listExternallyClosedTrades(): Promise<Trade[]> {
  const db = getDb();
  return db
    .select()
    .from(trades)
    .where(and(eq(trades.status, "closed"), eq(trades.closeReason, "external")));
}

/**
 * Закрытые сделки без атрибуции SL/TP — закрыты на бирже мимо приложения (`external`)
 * или вручную через Bablo (`manual`). Админ может вручную проставить sl/tp для инсайтов
 * и дневных лимитов.
 */
export async function listUnclassifiedClosedTrades(): Promise<Trade[]> {
  const db = getDb();
  return db
    .select()
    .from(trades)
    .where(and(eq(trades.status, "closed"), inArray(trades.closeReason, ["external", "manual"])))
    .orderBy(desc(trades.closedAt));
}
