import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTradeInsights, toInsightInput, type InsightTradeInput } from "./insights.js";

const TZ = 180; // UTC+3

function trade(input: {
  openedHourUtc: number;
  closeReason?: string | null;
  resultR: number | null;
  day?: string;
  /** Цена входа/стопа — для сделок, где стоп уведён в прибыль (см. history/outcome.ts). */
  entryPrice?: number | null;
  slPrice?: number | null;
  side?: string;
  statsOutcome?: string | null;
  intuitiveOutcome?: string | null;
}): InsightTradeInput {
  const day = input.day ?? "2026-07-13";
  return {
    openedAt: new Date(`${day}T${String(input.openedHourUtc).padStart(2, "0")}:00:00Z`),
    closeReason: input.closeReason ?? null,
    resultR: input.resultR,
    // По умолчанию стоп ниже входа — обычный защитный SL лонга.
    entryPrice: input.entryPrice ?? 100,
    slPrice: input.slPrice ?? 90,
    side: input.side ?? "long",
    statsOutcome: input.statsOutcome ?? null,
    intuitiveOutcome: input.intuitiveOutcome ?? null,
  };
}

test("computeTradeInsights: пустой список — пустые часы", () => {
  assert.deepEqual(computeTradeInsights([], TZ).hourlyOutcomes, []);
});

// Сервер отдаёт ВСЕ часы с хотя бы одной сделкой (без фильтра ≥50% тейков и без
// сортировки по силе) — полный список по порядку часа, раскладку дня делает UI.
test("computeTradeInsights: hourlyOutcomes — все часы со сделками, по номеру часа", () => {
  const trades = [
    trade({ openedHourUtc: 4, resultR: 1, closeReason: "tp" }), // 07:00 локально — 3/3
    trade({ openedHourUtc: 4, resultR: 1, closeReason: "tp" }),
    trade({ openedHourUtc: 4, resultR: 1, closeReason: "tp" }),
    trade({ openedHourUtc: 10, resultR: 1, closeReason: "tp" }), // 13:00 локально — 1/2
    trade({ openedHourUtc: 10, resultR: -1, closeReason: "sl" }),
    // 12:00 локально — 1/3 тейков (час с долей < 50% тоже попадает в ответ)
    trade({ openedHourUtc: 9, resultR: -1, closeReason: "sl" }),
    trade({ openedHourUtc: 9, resultR: -1, closeReason: "sl" }),
    trade({ openedHourUtc: 9, resultR: 1, closeReason: "tp" }),
  ];
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [
    { hour: 7, tpCount: 3, total: 3 },
    { hour: 12, tpCount: 1, total: 3 },
    { hour: 13, tpCount: 1, total: 2 },
  ]);
});

test("computeTradeInsights: прибыльный external без отметки — вне часа вовсе", () => {
  // До 23.11.2026 такая сделка шла в total и портила винрейт часа нулём в tpCount.
  // Теперь исход неизвестен, пока не проставлена отметка, — часа она не касается.
  const insights = computeTradeInsights(
    [trade({ openedHourUtc: 4, resultR: 1, closeReason: "external" })],
    TZ,
  );
  assert.deepEqual(insights.hourlyOutcomes, []);
});

test("computeTradeInsights: переразметка в админке возвращает интуитивную сделку в час", () => {
  const insights = computeTradeInsights(
    [trade({ openedHourUtc: 4, resultR: 1, closeReason: "external", statsOutcome: "tp" })],
    TZ,
  );
  assert.deepEqual(insights.hourlyOutcomes, [{ hour: 7, tpCount: 1, total: 1 }]);
});

test("computeTradeInsights: сделка без результата не попадает в часы", () => {
  assert.deepEqual(computeTradeInsights([trade({ openedHourUtc: 4, resultR: null })], TZ).hourlyOutcomes, []);
});

test("computeTradeInsights: стоп, уведённый в прибыль — тейк в часах, не стоп", () => {
  const trades = [
    // SL подтянут на 110 (выше входа), закрылось в +1R — по логике это тейк
    trade({ openedHourUtc: 4, resultR: 1, closeReason: "sl", entryPrice: 100, slPrice: 110 }),
    // обычный стоп в минус
    trade({ openedHourUtc: 9, resultR: -1, closeReason: "sl", entryPrice: 100, slPrice: 90 }),
  ];
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [
    { hour: 7, tpCount: 1, total: 1 },
    { hour: 12, tpCount: 0, total: 1 },
  ]);
});

test("computeTradeInsights: ручной оверрайд исхода меняет тейки часа", () => {
  const trades = [
    // Реальный стоп, но помечен тейком вручную → в часе считается тейком
    trade({
      openedHourUtc: 4,
      resultR: -1,
      closeReason: "sl",
      entryPrice: 100,
      slPrice: 90,
      statsOutcome: "tp",
    }),
  ];
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [{ hour: 7, tpCount: 1, total: 1 }]);
});

test("computeTradeInsights: отметка «как закрылась бы» делает интуитивную сделку тейком часа", () => {
  // Просьба пользователя от 22.11.2026: закрыла руками до тейка (+0.5R, «other»), отметила
  // «по тейку» — в винрейте часа сделка должна считаться тейком.
  const trades = [
    trade({ openedHourUtc: 8, closeReason: "manual", resultR: 0.5, intuitiveOutcome: "tp" }),
    trade({ openedHourUtc: 8, closeReason: "manual", resultR: 0.5, intuitiveOutcome: "sl" }),
    trade({ openedHourUtc: 8, closeReason: "manual", resultR: 0.5 }),
  ];
  // 8:00 UTC = 11:00 МСК. Считаются только отмеченные: тейк и стоп. Третья, без отметки,
  // в час не идёт вовсе (просьба пользователя от 23.11.2026) — поэтому total 2, а не 3.
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [{ hour: 11, tpCount: 1, total: 2 }]);
});

test("computeTradeInsights: ручное закрытие в окне «почти 2R» — тейк часа без отметки", () => {
  // Исход у такой сделки известен (тейк 2R), поэтому отметки она не ждёт и в
  // статистику часов идёт сразу. 8:00 UTC = 11:00 МСК.
  const trades = [
    trade({ openedHourUtc: 8, closeReason: "external", resultR: 1.96 }),
    trade({ openedHourUtc: 8, closeReason: "external", resultR: 1.5 }),
  ];
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [{ hour: 11, tpCount: 1, total: 1 }]);
});

test("computeTradeInsights: сделка «не учитывается» в часы не идёт", () => {
  // trades.stats_excluded (просьба пользователя от 10.12.2026): ночной тейк в 03:xx МСК
  // (00 UTC) из винрейта часа убран, соседняя сделка того же часа осталась.
  const trades = [
    { ...trade({ openedHourUtc: 0, closeReason: "tp", resultR: 1 }), statsExcluded: true },
    trade({ openedHourUtc: 0, closeReason: "sl", resultR: -1 }),
  ];
  assert.deepEqual(computeTradeInsights(trades, TZ).hourlyOutcomes, [
    { hour: 3, tpCount: 0, total: 1 },
  ]);
});

test("Стратегии используют сохранённую модель, старые сделки и начальные часы не распределяются", () => {
  const row = {
    openedAt: new Date("2026-12-29T08:00:00Z"), closeReason: "tp", resultR: "2",
    entryPrice: "100", slPrice: "90", side: "long", statsOutcome: null, intuitiveOutcome: null,
  };
  const win = toInsightInput({ ...row, entryAssessment: { model: "impulse" } });
  const loss = { ...win, closeReason: "sl", resultR: -1 };
  const { strategyOutcomes, hourlyOutcomes } = computeTradeInsights([
    win, loss, { ...win, model: "doubleExtreme" }, { ...loss, model: "engulfing" },
    toInsightInput({ ...row, entryAssessment: null }),
  ], TZ, [{ hour: 11, total: 10, tpCount: 6 }]);
  assert.deepEqual(strategyOutcomes, [
    { model: "impulse", total: 2, tpCount: 1 },
    { model: "doubleExtreme", total: 1, tpCount: 1 },
    { model: "engulfing", total: 1, tpCount: 0 },
    { model: "trendline", total: 0, tpCount: 0 },
  ]);
  assert.deepEqual(hourlyOutcomes, [{ hour: 11, total: 15, tpCount: 9 }]);
});

test("Стратегии и часы одинаково учитывают отметки, исключения и стоп в прибыли", () => {
  const manual = { ...trade({ openedHourUtc: 8, closeReason: "manual", resultR: 0.5 }), model: "trendline" as const };
  const insights = computeTradeInsights([
    manual, { ...manual, intuitiveOutcome: "tp" }, { ...manual, intuitiveOutcome: "sl" },
    { ...manual, closeReason: "tp", statsExcluded: true },
    { ...manual, closeReason: "tp", resultR: null },
    { ...manual, closeReason: "sl", slPrice: 105 },
  ], TZ);
  assert.deepEqual(insights.strategyOutcomes[3], { model: "trendline", total: 3, tpCount: 2 });
  assert.deepEqual(insights.hourlyOutcomes, [{ hour: 11, total: 3, tpCount: 2 }]);
});
