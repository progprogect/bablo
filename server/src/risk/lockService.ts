import { listDayResults } from "../db/repositories/dailyStats.js";
import { listRelevantManualBlocks } from "../db/repositories/manualTradingBlocks.js";
import { insertLockException, listActiveLocks, listLockExceptions } from "../db/repositories/riskLocks.js";
import { getRiskSettings } from "../db/repositories/settings.js";
import { getLastClosedTrade } from "../db/repositories/trades.js";
import { identifyLock, remainingLocks, type LockSource } from "./lockExceptions.js";
import { buildDayOffBlock, scheduleCheckDays, tuesdayLimit, type BlockType } from "./limits.js";
import { describeScheduleBlock } from "./manualBlocks.js";
import { toManualBlock } from "./manualBlocksService.js";
import { getTradingDayKey } from "./tradingDay.js";

// Один и тот же набор действующих ограничений для админки, дашборда и открытия сделки.
export async function resolveLocks(now = new Date()) {
  const [settings, rows, manual, exceptions, last] = await Promise.all([
    getRiskSettings(), listActiveLocks(now), listRelevantManualBlocks(now),
    listLockExceptions(now), getLastClosedTrade(),
  ]);
  const { resetHour, tzOffsetMinutes } = settings;
  const dayKey = getTradingDayKey(now, resetHour, tzOffsetMinutes);
  const limit = tuesdayLimit(now, dayKey, last?.closedAt ?? null, settings);
  // Одно ограничение за сделку вместо повторяющихся причин в админке.
  const relevant = limit ? rows.filter(row =>
    !["daily_take_profits", "daily_stop_losses", "weekday_off_plan_close"].includes(row.type)) : rows;
  const sources: LockSource[] = relevant.map(({ id, type, symbol, reason, until }) => ({
    id, type: type as BlockType, symbol: symbol ?? undefined, reason, until,
  }));
  const { losingDays, winningDays } = await listDayResults(scheduleCheckDays(dayKey), dayKey);
  const dayOff = buildDayOffBlock(now, dayKey, settings, losingDays, winningDays);
  if (limit) sources.push(limit);
  if (dayOff) sources.push(dayOff);
  // В админке пересекающиеся часы и окна отменяются отдельно.
  for (const row of manual) {
    const block = describeScheduleBlock(now, [toManualBlock(row)], tzOffsetMinutes);
    if (block) sources.push({ ...block, id: row.id });
  }
  const identified = sources.map(lock => identifyLock(lock, now, settings, last?.id ?? null));
  const active = remainingLocks(identified, exceptions, now);
  const ignored = new Set(identified
    .filter(item => item.lock.type === "manual_block" && !active.includes(item))
    .map(item => item.lock.id));
  const schedule = manual.filter(row => !ignored.has(row.id)).map(toManualBlock);
  const locks = active.map(item => item.lock).filter(lock => lock.type !== "manual_block");
  const combined = describeScheduleBlock(now, schedule, tzOffsetMinutes);
  if (combined) locks.push(combined);
  return { active, locks, settings, last };
}

export async function adminLocks() {
  const { active, settings } = await resolveLocks();
  return {
    tzOffsetMinutes: settings.tzOffsetMinutes,
    items: active.map(({ key, expires, lock, dismissible }) => ({
      dismissible,
      key, reason: lock.reason, symbol: lock.symbol,
      until: lock.until.toISOString(), expires: expires.toISOString(),
    })),
  };
}

export async function dismissLock(key: string) {
  const { active } = await resolveLocks();
  const match = active.find(item => item.key === key);
  if (!match?.dismissible || match.expires.getTime() <= Date.now()) return false;
  return insertLockException(key, match.lock.reason, match.expires);
}
