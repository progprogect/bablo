import { test } from "node:test";
import assert from "node:assert/strict";
import { isProfitLockedStop, resolveStatsResultR, resolveTradeOutcome } from "./outcome.js";

// Лонг: вход 100, исходный SL 90 (−1R). Ночное правило подтягивает стоп на 110 (+1R).
const longEntry = { closeReason: "sl", entryPrice: 100, side: "long" };

test("стоп на 1/1 с плюсовым результатом — это тейк, а не стоп", () => {
  const trade = { ...longEntry, slPrice: 110 };
  assert.equal(isProfitLockedStop(trade, 1), true);
  assert.equal(resolveTradeOutcome(trade, 1), "tp");
});

test("исходный защитный стоп — остаётся стопом", () => {
  const trade = { ...longEntry, slPrice: 90 };
  assert.equal(isProfitLockedStop(trade, -1), false);
  assert.equal(resolveTradeOutcome(trade, -1), "sl");
});

test("стоп на входе с нулевым результатом — безубыток", () => {
  assert.equal(resolveTradeOutcome({ ...longEntry, slPrice: 100 }, 0), "be");
});

test("стоп на входе, но partial дал прибыль — тейк", () => {
  // SL на цене входа (сторона прибыли), суммарный R положительный за счёт partial
  assert.equal(resolveTradeOutcome({ ...longEntry, slPrice: 100 }, 0.7), "tp");
});

test("стоп уведён в прибыль, но закрыло в минус (проскальзывание) — стоп", () => {
  assert.equal(resolveTradeOutcome({ ...longEntry, slPrice: 110 }, -0.3), "sl");
});

test("шорт: стоп ниже входа с плюсом — тейк", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 90, side: "short" };
  assert.equal(resolveTradeOutcome(trade, 1), "tp");
});

test("шорт: стоп выше входа в минус — стоп", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 110, side: "short" };
  assert.equal(resolveTradeOutcome(trade, -1), "sl");
});

test("обычный тейк и ручное закрытие не меняются", () => {
  assert.equal(resolveTradeOutcome({ closeReason: "tp", entryPrice: 100, slPrice: 90, side: "long" }, 3), "tp");
  assert.equal(
    resolveTradeOutcome({ closeReason: "manual", entryPrice: 100, slPrice: 90, side: "long" }, 0.5),
    "other",
  );
  assert.equal(
    resolveTradeOutcome({ closeReason: "external", entryPrice: 100, slPrice: 90, side: "long" }, -0.4),
    "other",
  );
});

test("стоп с положительным R — тейк даже без данных о положении стопа", () => {
  // Защитный стоп в плюс закрыться не может (для лонга он ниже входа), значит плюс на
  // стопе — зафиксированная прибыль: например, partial, изменённая прямо на бирже.
  assert.equal(resolveTradeOutcome({ closeReason: "sl", entryPrice: null, slPrice: null, side: "long" }, 1), "tp");
});

test("стоп в плюс при ИСХОДНОМ защитном стопе — тейк (partial мимо приложения)", () => {
  // Кейс 20.08.2026: partial 70% передвинута на бирже и исполнилась, остаток выбило по
  // исходному SL ниже входа, суммарно +1.1R. Экономически это тейк, а не стоп.
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 90, side: "long" };
  assert.equal(resolveTradeOutcome(trade, 1.1), "tp");
});

test("ручной оверрайд главнее авто-правил: стоп помечен тейком", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 90, side: "long", statsOutcome: "tp" };
  assert.equal(resolveTradeOutcome(trade, -1), "tp");
});

test("ручной оверрайд может и понизить: тейк помечен стопом", () => {
  const trade = { closeReason: "tp", entryPrice: 100, slPrice: 90, side: "long", statsOutcome: "sl" };
  assert.equal(resolveTradeOutcome(trade, 3), "sl");
});

test("ручной оверрайд перебивает и безубыток", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 100, side: "long", statsOutcome: "sl" };
  assert.equal(resolveTradeOutcome(trade, 0), "sl");
});

test("оверрайд снят (null) — снова авто", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 110, side: "long", statsOutcome: null };
  assert.equal(resolveTradeOutcome(trade, 1), "tp");
});

test("мусор в оверрайде игнорируется, работает авто", () => {
  const trade = { closeReason: "sl", entryPrice: 100, slPrice: 90, side: "long", statsOutcome: "garbage" };
  assert.equal(resolveTradeOutcome(trade, -1), "sl");
});

test("resolveStatsResultR: без ручного столбца R — фактический результат", () => {
  assert.equal(resolveStatsResultR({ statsRrPreset: null, resultR: 20 }, "tp"), 20);
  assert.equal(resolveStatsResultR({ statsRrPreset: "none", resultR: 20 }, "tp"), 20);
  assert.equal(resolveStatsResultR({ statsRrPreset: "", resultR: -1 }, "sl"), -1);
});

test("resolveStatsResultR: ручной столбец R задаёт R для статистики", () => {
  // Сделка записана как 20R (неверный риск), в админке выбран столбец 2R → в статистику +2R
  assert.equal(resolveStatsResultR({ statsRrPreset: "1/2", resultR: 20 }, "tp"), 2);
  assert.equal(resolveStatsResultR({ statsRrPreset: "1/1.5", resultR: 9 }, "tp"), 1.5);
  // Шаг округления 0.5: 1.12R → 1R, 1.26R → 1.5R, 2.95R → 3R
  assert.equal(resolveStatsResultR({ statsRrPreset: null, resultR: 1.12 }, "tp"), 1);
  assert.equal(resolveStatsResultR({ statsRrPreset: null, resultR: 1.26 }, "tp"), 1.5);
  assert.equal(resolveStatsResultR({ statsRrPreset: null, resultR: 2.95 }, "tp"), 3);
  assert.equal(resolveStatsResultR({ statsRrPreset: null, resultR: -1.1185 }, "sl"), -1);
});

test("resolveStatsResultR: знак берётся от исхода", () => {
  assert.equal(resolveStatsResultR({ statsRrPreset: "1/2", resultR: -1 }, "sl"), -2);
  // БУ и неклассифицированные — остаётся факт
  assert.equal(resolveStatsResultR({ statsRrPreset: "1/2", resultR: 0 }, "be"), 0);
  assert.equal(resolveStatsResultR({ statsRrPreset: "1/2", resultR: 0.4 }, "other"), 0.5);
});

test("resolveStatsResultR: мусорный пресет игнорируется", () => {
  assert.equal(resolveStatsResultR({ statsRrPreset: "garbage", resultR: 7 }, "tp"), 7);
});

test("отметка «как закрылась бы» учитывается как исход интуитивной сделки", () => {
  const base = { closeReason: "manual", entryPrice: 100, slPrice: 90, side: "long" };
  assert.equal(resolveTradeOutcome({ ...base, intuitiveOutcome: "tp" }, 0.5), "tp");
  assert.equal(resolveTradeOutcome({ ...base, intuitiveOutcome: "sl" }, 0.5), "sl");
  // Снятая отметка — снова авто-правила: +0.5R вручную это «other».
  assert.equal(resolveTradeOutcome({ ...base, intuitiveOutcome: null }, 0.5), "other");
  // Отметка сильнее безубытка: ручное закрытие в ноль с отметкой «по тейку» — тейк.
  assert.equal(resolveTradeOutcome({ ...base, intuitiveOutcome: "tp" }, 0), "tp");
});

test("отметка не перебивает реальные тейк/стоп и переразметку в админке", () => {
  // У сделок, закрытых своим SL/TP, отметки не бывает — но и пришедшая не действует.
  assert.equal(
    resolveTradeOutcome(
      { closeReason: "sl", entryPrice: 100, slPrice: 90, side: "long", intuitiveOutcome: "tp" },
      -1,
    ),
    "sl",
  );
  // Переразметка в админке (statsOutcome) главнее отметки.
  assert.equal(
    resolveTradeOutcome(
      {
        closeReason: "manual",
        entryPrice: 100,
        slPrice: 90,
        side: "long",
        statsOutcome: "be",
        intuitiveOutcome: "tp",
      },
      0.5,
    ),
    "be",
  );
});

test("R отметки: тейк — ровно +1R, стоп — ровно −1R, факт не важен", () => {
  // Решение пользователя от 23.11.2026: «R/R 1/1» в строке и в статистике, потому что
  // фактический R руками закрытой сделки («+0.44R») рядом с «По тейку» ничего не значит.
  const base = { closeReason: "manual", resultR: 0.44 };
  assert.equal(resolveStatsResultR({ ...base, intuitiveOutcome: "tp" }, "tp"), 1);
  assert.equal(resolveStatsResultR({ ...base, intuitiveOutcome: "sl" }, "sl"), -1);
  // Без отметки — прежний факт, округлённый шагом 0.5.
  assert.equal(resolveStatsResultR(base, "other"), 0.5);
});

test("R отметки: столбец R из админки главнее, реальные тейк/стоп не трогаются", () => {
  assert.equal(
    resolveStatsResultR(
      { closeReason: "manual", resultR: 0.44, intuitiveOutcome: "tp", statsRrPreset: "1/3" },
      "tp",
    ),
    3,
  );
  // Сделка закрыта своим тейком: её R — факт, пришедшая отметка ничего не меняет.
  assert.equal(
    resolveStatsResultR({ closeReason: "tp", resultR: 2.1, intuitiveOutcome: "sl" }, "tp"),
    2,
  );
});

// --- Окно «почти 2R» (просьба пользователя от 09.12.2026) ---

test("почти 2R: ручное закрытие от 1.95R до 2R — тейк, и в статистике ровно 2R", () => {
  const manual = { closeReason: "manual", entryPrice: 100, slPrice: 90, side: "long" };
  assert.equal(resolveTradeOutcome(manual, 1.96), "tp");
  assert.equal(resolveStatsResultR({ ...manual, resultR: 1.96 }, "tp"), 2);
  // Граница снизу включительно, закрытие на бирже — то же самое.
  const external = { ...manual, closeReason: "external" };
  assert.equal(resolveTradeOutcome(external, 1.95), "tp");
  assert.equal(resolveStatsResultR({ ...external, resultR: 1.95 }, "tp"), 2);
});

test("почти 2R: вне окна ручное закрытие остаётся ручным", () => {
  const manual = { closeReason: "manual", entryPrice: 100, slPrice: 90, side: "long" };
  // Ниже порога — как раньше (пример 09.12.2026: 1.89R по факту — не в окне).
  assert.equal(resolveTradeOutcome(manual, 1.94), "other");
  assert.equal(resolveTradeOutcome(manual, 1.89), "other");
  // От 2R и выше — об этом просьбы не было, граница строгая.
  assert.equal(resolveTradeOutcome(manual, 2), "other");
  assert.equal(resolveTradeOutcome(manual, 2.4), "other");
});

test("почти 2R: явные решения главнее — отметка и переразметка в админке", () => {
  const manual = { closeReason: "manual", entryPrice: 100, slPrice: 90, side: "long" };
  assert.equal(resolveTradeOutcome({ ...manual, intuitiveOutcome: "sl" }, 1.97), "sl");
  assert.equal(resolveTradeOutcome({ ...manual, statsOutcome: "be" }, 1.97), "be");
  // Закрытие своим тейком не трогается: исход и так тейк, R — факт с округлением.
  assert.equal(resolveTradeOutcome({ ...manual, closeReason: "tp" }, 1.97), "tp");
});

test("пометка сделки TIA от 09.12.2026: в истории тейк 2R, для риск-движка — без изменений", () => {
  // Миграция 0028 ставит отметку «по тейку» и столбец R 1/2 (факт — 1.89R, ниже окна).
  const trade = { closeReason: "external", entryPrice: 0.2427, slPrice: 0.241, side: "long" };
  const marked = { ...trade, intuitiveOutcome: "tp", statsRrPreset: "1/2" };
  // История и статистика: «По тейку, R/R 1/2».
  assert.equal(resolveTradeOutcome(marked, 1.889), "tp");
  assert.equal(resolveStatsResultR({ ...marked, resultR: 1.889 }, "tp"), 2);
  // Риск-движок отметку не видит (risk/service.ts → outcomeOfTrade), а 1.89R вне окна
  // «почти 2R» — день задним числом не переоценивается.
  assert.equal(resolveTradeOutcome(trade, 1.889), "other");
});
