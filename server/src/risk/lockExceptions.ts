import type { Block } from "./limits.js";
import { getNextResetAt, getTradingDayKey } from "./tradingDay.js";

export type LockSource = Block & { id?: number };
export type ExceptionClock = { resetHour: number; tzOffsetMinutes: number };

// Пересчёт меняет id вычисленных блокировок. Срок и источник переживают пересчёт.
// Дневные счётчики проверяются заново после каждой закрытой сделки.
export function identifyLock(lock: LockSource, now: Date, clock: ExceptionClock, lastTradeId: number | null) {
  const { type, symbol, until } = lock;
  const day = getTradingDayKey(now, clock.resetHour, clock.tzOffsetMinutes);
  const reset = getNextResetAt(now, clock.resetHour, clock.tzOffsetMinutes);
  const expires = new Date(Math.min(reset.getTime(), until.getTime()));
  let source: number | null = null;
  switch (type) {
    case "walk":
    case "valerian":
    case "voluntary_pause":
    case "manual_block":
      if (lock.id === undefined) throw new Error("Нет идентификатора ограничения");
      source = lock.id;
      break;
    case "tuesday_limit":
    case "daily_loss":
    case "daily_stop_losses":
    case "daily_take_profits":
    case "daily_mixed_outcomes":
    case "asset_sl_today":
    case "cooldown":
      source = lastTradeId;
      break;
  }
  const key = JSON.stringify([day, type, symbol ?? null, until.toISOString(), source]);
  return { key, expires, lock, dismissible: type !== "intuitive_intervention" };
}

export function remainingLocks(
  locks: ReturnType<typeof identifyLock>[],
  exceptions: { key: string; expires: Date }[],
  now: Date,
) {
  const skipped = new Set(exceptions.filter(e => e.expires > now).map(e => e.key));
  return locks.filter(item => item.expires > now && (!item.dismissible || !skipped.has(item.key)));
}
