import { gt, inArray } from "drizzle-orm";
import { getDb } from "../client.js";
import { lockExceptions, riskLocks } from "../schema.js";
import type { Block, BlockType } from "../../risk/limits.js";

export type RiskLockRow = typeof riskLocks.$inferSelect;

const MANAGED_TYPES: BlockType[] = [
  "cooldown",
  "daily_loss",
  "daily_stop_losses",
  "take_streak",
  "edge_stops",
  "daily_take_profits",
  "daily_mixed_outcomes",
  "first_strong_tp",
  "weekday_off_plan_close",
  "first_stop_closes_day",
  "asset_sl_today",
];

/**
 * Типы, которых в коде больше нет: удаляются вместе с управляемыми, чтобы после
 * переименования или отмены правила старая строка не осталась в таблице навсегда.
 * `daily_profit` (+3R за день) и `daily_strong_tp` (тейк ≥ 2R) отменены 25.10.2026:
 * прибыль день больше не закрывает — но лок, поставленный до выката, надо снять.
 */
const RETIRED_TYPES: string[] = [
  "daily_recovery_after_sl",
  "daily_profit",
  "daily_strong_tp",
  // Лестница пауз (правило #14) отменена 17.11.2026 — её заменили правила #20/#21
  // (risk/streakDaysOff.ts); лок, поставленный до выката, снимается при пересборке.
  "stop_chain",
  // Правило #23 переименовано 07.12.2026, когда к воскресенью добавилась пятница:
  // sunday_first_stop → first_stop_closes_day.
  "sunday_first_stop",
];

export async function listActiveLocks(now: Date = new Date()): Promise<RiskLockRow[]> {
  const db = getDb();
  return db.select().from(riskLocks).where(gt(riskLocks.until, now));
}

/**
 * Добавляет ОДИН лок, не трогая остальные — для блокировок, которые не пересобираются
 * расчётом (пауза «не в ресурсе»: её ставит ответ пользователя, а не состояние дня).
 * Такие типы намеренно не входят в MANAGED_TYPES, иначе replaceManagedLocks их сотрёт.
 */
export async function createLock(block: Block): Promise<void> {
  const db = getDb();
  await db.insert(riskLocks).values({
    type: block.type,
    reason: block.reason,
    until: block.until,
    symbol: block.symbol ?? null,
  });
}

/**
 * Полностью пересобирает управляемые типы блокировок из свежего расчёта чистой
 * risk-логики. Вызывается один раз после закрытия сделки — гарантирует отсутствие
 * рассинхронизации со старыми записями.
 */
export async function replaceManagedLocks(blocks: Block[]): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.delete(riskLocks).where(inArray(riskLocks.type, [...MANAGED_TYPES, ...RETIRED_TYPES]));
    if (blocks.length) {
      await tx.insert(riskLocks).values(blocks.map(({ type, reason, until, symbol }) => ({
        type, reason, until, symbol: symbol ?? null,
      })));
    }
  });
}

export function listLockExceptions(now: Date) {
  return getDb().select().from(lockExceptions).where(gt(lockExceptions.expires, now));
}

export async function insertLockException(key: string, reason: string, expires: Date) {
  const rows = await getDb().insert(lockExceptions).values({ key, reason, expires })
    .onConflictDoNothing().returning({ key: lockExceptions.key });
  return rows.length === 1;
}
