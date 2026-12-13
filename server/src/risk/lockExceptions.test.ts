import test from "node:test";
import assert from "node:assert/strict";
import { identifyLock, remainingLocks, type LockSource } from "./lockExceptions.js";
import { pickEffectiveBlock } from "./limits.js";

const now = new Date("2026-12-13T10:00:00Z");
const clock = { resetHour: 7, tzOffsetMinutes: 180 };
const reset = new Date("2026-12-14T04:00:00Z");
const source: LockSource = { type: "take_streak", id: 1, reason: "Выходной", until: reset };
const lock = (overrides: Partial<LockSource> = {}, last = 8) =>
  identifyLock({ ...source, ...overrides }, now, clock, last);

test("Сразу после отмены гейт пропускает, пересборка той же серии не возвращает её", () => {
  const block = lock();
  const gate = (exceptions: typeof block[]) => pickEffectiveBlock(
    remainingLocks([lock({ id: 9 })], exceptions, now).map(item => item.lock));
  assert.equal(gate([])?.type, "take_streak");
  assert.equal(gate([block]), null);
  const next = lock({ until: new Date("2026-12-15T04:00:00Z") });
  assert.equal(remainingLocks([next], [block], now).length, 1);
});

test("Отмена только до следующего сброса даже для двухдневной паузы", () => {
  const pause = lock({ type: "valerian", until: new Date("2026-12-15T04:00:00Z") });
  assert.deepEqual(pause.expires, reset);
  const tomorrow = identifyLock(pause.lock, reset, clock, 8);
  assert.notEqual(tomorrow.key, pause.key);
  assert.deepEqual(remainingLocks([tomorrow], [pause], reset), [tomorrow]);
});

test("Отмена не затрагивает другие причины, новые паузы и другой актив", () => {
  for (const type of ["walk", "manual_block", "valerian", "voluntary_pause"] as const) {
    const first = lock({ type });
    const others = [lock({ type, id: 2 }), lock({ type: "weekday_day_off" }), lock()];
    assert.deepEqual(remainingLocks([first, ...others], [first], now), others);
  }
  const a = lock({ type: "asset_sl_today", symbol: "A" });
  const b = lock({ type: "asset_sl_today", symbol: "B" });
  assert.deepEqual(remainingLocks([a, b], [a], now), [b]);
});

test("Новая сделка заново включает дневные лимиты, короткая пауза не продлевается", () => {
  for (const type of ["daily_take_profits", "daily_loss", "daily_stop_losses", "daily_mixed_outcomes"] as const) {
    const first = lock({ type });
    const next = lock({ type }, 9);
    assert.deepEqual(remainingLocks([next], [first], now), [next]);
  }
  const until = new Date(now.getTime() + 1000);
  assert.deepEqual(lock({ type: "cooldown", until }).expires, until);
});
