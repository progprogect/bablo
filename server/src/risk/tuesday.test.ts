import test from "node:test";
import assert from "node:assert/strict";
import { buildDayOffBlock, disabledSymbols, scheduleCheckDays, tuesdayLimit } from "./limits.js";
import { getTradingDayKey } from "./tradingDay.js";

const config = { resetHour: 7, tzOffsetMinutes: 180 };
const now = new Date("2026-12-29T04:00:00Z");
const tuesday = "2026-12-29";
const monday = "2026-12-28";

test("Вторник открывается только после положительного итога непосредственно предшествующего ПН", () => {
  assert.deepEqual(scheduleCheckDays(tuesday), [monday]);
  assert.deepEqual(scheduleCheckDays("2027-06-01"), ["2027-05-31"]);
  assert.deepEqual(scheduleCheckDays("2030-01-01"), ["2029-12-31"]);
  assert.equal(buildDayOffBlock(now, tuesday, config, new Set(), new Set([monday])), null);
  for (const losses of [[], [monday]]) {
    const off = buildDayOffBlock(now, tuesday, config, new Set(losses), new Set(["2026-12-21"]));
    assert.equal(off?.type, "weekday_day_off");
    assert.equal(off?.until.toISOString(), "2026-12-30T04:00:00.000Z");
  }
  assert.ok(buildDayOffBlock(now, "2026-12-22", config, new Set(), new Set(["2026-12-21"])));
});

test("Любое закрытие во вторник исчерпывает лимит, включая ночь до 07:00 среды", () => {
  const before = new Date(now.getTime() - 1);
  assert.equal(tuesdayLimit(now, tuesday, null, config), null);
  assert.equal(tuesdayLimit(now, tuesday, before, config), null);
  const end = new Date("2026-12-30T04:00Z");
  const night = new Date(end.getTime() - 1);
  for (const closedAt of [now, night]) {
    const lock = tuesdayLimit(night, tuesday, closedAt, config);
    assert.equal(lock?.type, "tuesday_limit");
    assert.deepEqual(lock?.until, end);
  }
  assert.equal(tuesdayLimit(end, "2026-12-30", night, config), null);
});

test("Блок WLD определяется торговым днём независимо от выходного и исключений", () => {
  const blocked = (iso: string) => disabledSymbols(getTradingDayKey(new Date(iso), 7, 180));
  assert.deepEqual(blocked("2026-12-29T03:59Z"), []);
  assert.deepEqual(blocked("2026-12-29T04:00Z"), ["WLD-USDT"]);
  assert.deepEqual(blocked("2026-12-30T03:59Z"), ["WLD-USDT"]);
  assert.deepEqual(blocked("2026-12-30T04:00Z"), []);
});
