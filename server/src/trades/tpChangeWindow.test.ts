import { test } from "node:test";
import assert from "node:assert/strict";
import { canChangeTp } from "./tpChangeWindow.js";

test("смена тейка доступна с открытия до 15:00, включая переход через полночь", () => {
  const opened = new Date("2026-12-13T23:55:00Z");
  const start = opened.getTime();
  assert.equal(canChangeTp(opened, start - 1), false);
  assert.equal(canChangeTp(opened, start), true);
  assert.equal(canChangeTp(opened, start + 899999), true);
  assert.equal(canChangeTp(opened, start + 900000), false);
  assert.equal(canChangeTp(opened, start + 900001), false);
  assert.equal(canChangeTp(new Date(NaN), start), false);
});
