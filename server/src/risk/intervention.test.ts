import test from "node:test";
import assert from "node:assert/strict";
import { buildInterventionBlock, isInterventionClose, pickEffectiveBlock } from "./limits.js";
import { identifyLock, remainingLocks } from "./lockExceptions.js";

const clock = { resetHour: 7, tzOffsetMinutes: 180 };

test("Вмешательство определяется причиной полного закрытия, включая ручное в приложении", () => {
  for (const reason of ["manual", "external"]) assert.ok(isInterventionClose(reason));
  for (const reason of ["sl", "tp", "partialTp", ""]) assert.ok(!isInterventionClose(reason));
});

test("Пауза до второго сброса с учётом времени плана и перехода года", () => {
  const end = (date: string) => buildInterventionBlock(new Date(date), clock).until.toISOString();
  assert.equal(end("2026-12-31T03:59:59.999Z"), "2027-01-01T04:00:00.000Z");
  assert.equal(end("2026-12-31T04:00:00Z"), "2027-01-02T04:00:00.000Z");
  const custom = buildInterventionBlock(new Date("2026-12-31T16:00Z"), { resetHour: 9, tzOffsetMinutes: -300 });
  assert.equal(custom.until.toISOString(), "2027-01-02T14:00:00.000Z");
});

test("Пауза глобальная и неснимаемая в оба дня, истекает точно на втором сбросе", () => {
  const now = new Date("2026-12-21T11:00Z");
  const block = buildInterventionBlock(now, clock);
  for (const time of [now, new Date("2026-12-22T04:00Z"), new Date("2026-12-23T03:59:59.999Z"), block.until]) {
    const item = identifyLock(block, time, clock, 7);
    assert.equal(item.dismissible, false);
    const active = remainingLocks([item], [{ key: item.key, expires: block.until }], time);
    assert.equal(pickEffectiveBlock(active.map(row => row.lock)), time < block.until ? block : null);
  }
});
