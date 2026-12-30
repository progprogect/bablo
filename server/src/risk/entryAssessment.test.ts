import { test } from "node:test";
import assert from "node:assert/strict";
import { allowsEntry, entryModels, parseAssessment } from "./entryAssessment.js";
import { buildVoluntaryPauseBlock, isGlobalBlock } from "./limits.js";

const assessment = {
  day: "2026-12-21", model: "impulse", tpPercent: 70, riskUsd: 120,
  checks: { impulseCandles: true, pullback: true, noImbalance: true },
  riskAccepted: true, outlook: "scenario",
};

test("Порог SL 30% включительно и оценка с шагом 10%", () => {
  for (let tp = 0; tp <= 100; tp += 10) assert.equal(allowsEntry(tp, assessment.checks), tp >= 70);
  for (const tpPercent of [-10, 69, 71, 80.5, 110, NaN, Infinity, "70", null]) {
    assert.equal(parseAssessment({ ...assessment, tpPercent }), null);
  }
});

test("Для всех моделей обязательны три отметки, посторонние поля отбрасываются", () => {
  for (const model of Object.keys(entryModels)) {
    for (let i = 0; i < 8; i++) {
      const checks = { impulseCandles: !!(i & 1), pullback: !!(i & 2), noImbalance: !!(i & 4) };
      const expected = { ...assessment, model, checks };
      assert.deepEqual(parseAssessment({ ...expected, extra: 1, checks: { ...checks, other: 1 } }), i === 7 ? expected : null);
    }
  }
});

test("Без оценки, принятия риска и сценария открытие запрещено", () => {
  for (const invalid of [undefined, null, {}, ...[
    { day: "" }, { model: "constructor" }, { model: "other" }, { riskAccepted: false }, { outlook: "regret" },
    { checks: {} }, { checks: { ...assessment.checks, pullback: 1 } }, { riskUsd: 0 }, { riskUsd: Infinity },
  ].map(patch => ({ ...assessment, ...patch }))]) assert.equal(parseAssessment(invalid), null);
});

test("Сожаление даёт глобальную паузу ровно на 15 минут даже через смену дня", () => {
  const block = buildVoluntaryPauseBlock(new Date("2026-12-21T03:55:00Z"), true);
  assert.equal(isGlobalBlock(block), true);
  assert.equal(block.reason, "Ты действуешь как профессиональный игрок в покер");
  assert.equal(block.until.toISOString(), "2026-12-21T04:10:00.000Z");
});
