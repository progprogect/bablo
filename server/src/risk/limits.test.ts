import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDayOffBlock,
  buildSelfDayOffBlock,
  buildVoluntaryPauseBlock,
  dayStopLimitForDayKey,
  dayTakeLimitForDayKey,
  evaluateAssetSlBlocks,
  evaluateCooldownBlock,
  evaluateDailyLimitBlocks,
  evaluateThursdayTakes,
  evaluateFirstTradeStrongTpBlock,
  evaluateFirstStopClosesDayBlock,
  evaluateWeekdayOffPlanCloseBlock,
  isGlobalBlock,
  isStrongTakeProfit,
  isTpRatioAllowed,
  pickEffectiveBlock,
  type DailyLimitCounters,
} from "./limits.js";

const CONFIG = { cooldownMinutes: 60, dailyLossLimitR: -2, dailyProfitLimitR: 3, resetHour: 7, tzOffsetMinutes: 180 };

function counters(partial: Partial<DailyLimitCounters> = {}): DailyLimitCounters {
  return {
    sumR: 0,
    slCount: 0,
    tpCount: 0,
    outcomes: [],
    ...partial,
  };
}

test("evaluateDailyLimitBlocks: сумма выше -2R, одна закрытая сделка — блоков нет", () => {
  const blocks = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: -1, slCount: 1 }), CONFIG);
  assert.deepEqual(blocks, []);
});

// Правило #3 (+3R за день) отменено 25.10.2026: прибыль день не закрывает.
test("evaluateDailyLimitBlocks: прибыль за день блока не даёт, сколько бы её ни было", () => {
  const now = new Date("2026-07-13T10:00:00Z");
  for (const sumR of [2.85, 3, 5, 12]) {
    assert.deepEqual(
      evaluateDailyLimitBlocks(now, counters({ sumR, tpCount: 3 }), CONFIG),
      [],
      `${sumR}R`,
    );
  }
});

test("evaluateDailyLimitBlocks: сумма достигла -2R — блок до следующего сброса", () => {
  const blocks = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: -2, slCount: 1 }), CONFIG);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type, "daily_loss");
});

test("evaluateDailyLimitBlocks: сумма превысила -2R (например -3R) — блок сохраняется", () => {
  const blocks = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: -3, slCount: 1 }), CONFIG);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type, "daily_loss");
});

test("evaluateDailyLimitBlocks: 2 сделки за день закрыты по стопу — блок независимо от суммы R", () => {
  const blocks = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: 0.5, slCount: 2 }), CONFIG);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type, "daily_stop_losses");
});

test("evaluateDailyLimitBlocks: текст блока по стопам — коротко и без упоминания серии", () => {
  const two = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ slCount: 2 }), CONFIG);
  assert.equal(two[0]?.reason, "2 стопа за день — дадим себе и графику расторговаться");
  assert.doesNotMatch(two[0]?.reason ?? "", /сери/i);
});

test("evaluateDailyLimitBlocks: причины помещаются в плашку — не длиннее 60 символов", () => {
  // Под причиной на дашборде идёт крупный таймер: длинный текст уезжает на 3–4 строки
  // и плашка перестаёт читаться (замечание пользователя 02.10.2026).
  const all = [
    ...evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: -2, slCount: 2 }), CONFIG),
    ...evaluateDailyLimitBlocks(
      new Date("2026-07-13T10:00:00Z"),
      counters({ sumR: 1, tpCount: 1, slCount: 1 }),
      CONFIG,
    ),
  ];
  assert.ok(all.length >= 3, "проверяем все дневные причины разом");
  for (const block of all) {
    assert.ok(block.reason.length <= 60, `${block.type}: ${block.reason.length} символов — ${block.reason}`);
  }
});

test("evaluateDailyLimitBlocks: 1 сделка по стопу — блока по этому правилу нет", () => {
  const blocks = evaluateDailyLimitBlocks(new Date("2026-07-13T10:00:00Z"), counters({ sumR: 0.5, slCount: 1 }), CONFIG);
  assert.deepEqual(blocks, []);
});

// Правила #5 (два тейка) и #6 (тейк ≥ 2R) отменены 25.10.2026: пока идут тейки,
// торговать можно дальше — день заканчивает стоп, а не прибыль.
test("evaluateDailyLimitBlocks: тейки день не закрывают — ни числом, ни размером", () => {
  const now = new Date("2026-07-13T10:00:00Z");
  assert.deepEqual(evaluateDailyLimitBlocks(now, counters({ sumR: 2, tpCount: 1 }), CONFIG), []);
  assert.deepEqual(evaluateDailyLimitBlocks(now, counters({ sumR: 2, tpCount: 2 }), CONFIG), []);
  assert.deepEqual(evaluateDailyLimitBlocks(now, counters({ sumR: 6, tpCount: 4 }), CONFIG), []);
});

test("evaluateDailyLimitBlocks: за день есть и тейк, и стоп — блок в любом порядке", () => {
  // Тейк 1R потом стоп (итог 0R) и стоп потом тейк дают одни и те же счётчики —
  // правило #15 смотрит на факт «был и тейк, и стоп», порядок ему не нужен.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-07-13T10:00:00Z"),
    counters({ sumR: 0, slCount: 1, tpCount: 1 }),
    CONFIG,
  );
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.type, "daily_mixed_outcomes");
});

test("evaluateDailyLimitBlocks: стоп, потом тейк 2R — день закрыт смешанным исходом", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-07-13T10:00:00Z"),
    counters({ sumR: 1, slCount: 1, tpCount: 1 }),
    CONFIG,
  );
  assert.deepEqual(blocks.map((b) => b.type), ["daily_mixed_outcomes"]);
  assert.equal(pickEffectiveBlock(blocks)?.type, "daily_mixed_outcomes");
});

test("evaluateDailyLimitBlocks: один тейк — день продолжается", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-07-13T10:00:00Z"),
    counters({ sumR: 1, tpCount: 1 }),
    CONFIG,
  );
  assert.deepEqual(blocks, []);
});

test("evaluateDailyLimitBlocks: несколько условий одновременно — несколько блоков", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-07-13T10:00:00Z"),
    counters({ sumR: -2, slCount: 2, tpCount: 2 }),
    CONFIG,
  );
  assert.equal(blocks.length, 3);
  assert.deepEqual(
    blocks.map((b) => b.type).sort(),
    ["daily_loss", "daily_mixed_outcomes", "daily_stop_losses"],
  );
});

// Признак «полного тейка» на блокировки больше не влияет — остался историей в daily_stats.
test("isStrongTakeProfit: 1.85R проходит допуск 0.2, 1.7R — нет", () => {
  assert.equal(isStrongTakeProfit(1.85), true);
  assert.equal(isStrongTakeProfit(2), true);
  assert.equal(isStrongTakeProfit(1.7), false);
});

test("evaluateCooldownBlock: нет предыдущей сделки — блока нет", () => {
  assert.equal(evaluateCooldownBlock(new Date(), null, 60, null), null);
});

test("evaluateCooldownBlock: после стопа 10 минут назад — активен блок до +60 минут", () => {
  const closedAt = new Date("2026-07-13T10:00:00Z");
  const now = new Date("2026-07-13T10:10:00Z");
  const block = evaluateCooldownBlock(now, closedAt, 60, "sl");
  assert.ok(block);
  assert.equal(block?.until.toISOString(), "2026-07-13T11:00:00.000Z");
});

test("evaluateCooldownBlock: после ТЕЙКА паузы нет", () => {
  const closedAt = new Date("2026-07-13T10:00:00Z");
  const now = new Date("2026-07-13T10:10:00Z");
  assert.equal(evaluateCooldownBlock(now, closedAt, 60, "tp"), null);
});

test("evaluateCooldownBlock: безубыток и ручное закрытие паузу оставляют", () => {
  const closedAt = new Date("2026-07-13T10:00:00Z");
  const now = new Date("2026-07-13T10:10:00Z");
  assert.ok(evaluateCooldownBlock(now, closedAt, 60, "be"));
  assert.ok(evaluateCooldownBlock(now, closedAt, 60, "other"));
  // Исход неизвестен (данных нет) — ведём себя как раньше, с паузой.
  assert.ok(evaluateCooldownBlock(now, closedAt, 60, null));
});

test("evaluateCooldownBlock: кулдаун истёк — блока нет", () => {
  const closedAt = new Date("2026-07-13T10:00:00Z");
  const now = new Date("2026-07-13T11:01:00Z");
  assert.equal(evaluateCooldownBlock(now, closedAt, 60, "sl"), null);
});

test("pickEffectiveBlock: выбирает блокировку с самым поздним until", () => {
  const shortBlock = { type: "cooldown" as const, reason: "a", until: new Date("2026-07-13T11:00:00Z") };
  const longBlock = { type: "daily_loss" as const, reason: "b", until: new Date("2026-07-14T04:00:00Z") };
  const effective = pickEffectiveBlock([shortBlock, longBlock]);
  assert.equal(effective?.type, "daily_loss");
});

test("pickEffectiveBlock: пустой список — null", () => {
  assert.equal(pickEffectiveBlock([]), null);
});

test("pickEffectiveBlock: игнорирует asset_sl_today — день целиком не закрывает", () => {
  const assetOnly = {
    type: "asset_sl_today" as const,
    reason: "По TIA уже был стоп сегодня — повторный вход завтра",
    until: new Date("2026-07-14T04:00:00Z"),
    symbol: "TIA-USDT",
  };
  assert.equal(pickEffectiveBlock([assetOnly]), null);

  const withGlobal = {
    type: "cooldown" as const,
    reason: "a",
    until: new Date("2026-07-13T11:00:00Z"),
  };
  assert.equal(pickEffectiveBlock([assetOnly, withGlobal])?.type, "cooldown");
});

test("evaluateAssetSlBlocks: пустой список — блоков нет", () => {
  assert.deepEqual(evaluateAssetSlBlocks(new Date("2026-07-13T10:00:00Z"), [], CONFIG), []);
});

test("evaluateAssetSlBlocks: уникальные символы со стопом — по блоку на каждый до сброса дня", () => {
  const blocks = evaluateAssetSlBlocks(
    new Date("2026-07-13T10:00:00Z"),
    ["TIA-USDT", "TAO-USDT", "TIA-USDT"],
    CONFIG,
  );
  assert.equal(blocks.length, 2);
  assert.deepEqual(
    blocks.map((b) => b.symbol).sort(),
    ["TAO-USDT", "TIA-USDT"],
  );
  assert.ok(blocks.every((b) => b.type === "asset_sl_today"));
  assert.ok(blocks.every((b) => b.until.toISOString() === "2026-07-14T04:00:00.000Z"));
  assert.equal(blocks.find((b) => b.symbol === "TIA-USDT")?.reason.includes("TIA"), true);
});

test("isGlobalBlock: asset_sl_today — false, остальные — true", () => {
  assert.equal(isGlobalBlock({ type: "asset_sl_today" }), false);
  assert.equal(isGlobalBlock({ type: "cooldown" }), true);
  assert.equal(isGlobalBlock({ type: "daily_stop_losses" }), true);
});

// Правило #11 (15.09.2026): после стопа цель не дальше 1/2.
test("isTpRatioAllowed: после стопа цель дальше 1/2 запрещена", () => {
  assert.equal(isTpRatioAllowed(3, true), false);
  assert.equal(isTpRatioAllowed(2.5, true), false);
  assert.equal(isTpRatioAllowed(2, true), true);
  assert.equal(isTpRatioAllowed(1.5, true), true);
  // Выравнивающий пресет 1/1.9 (TP на 1.9×R₀) под ограничение не попадает.
  assert.equal(isTpRatioAllowed(1.9, true), true);
});

test("isTpRatioAllowed: допуск на округление цены — 2.01R это всё ещё 1/2", () => {
  assert.equal(isTpRatioAllowed(2.01, true), true);
  assert.equal(isTpRatioAllowed(2.05, true), true);
  assert.equal(isTpRatioAllowed(2.06, true), false);
});

test("isTpRatioAllowed: предыдущая сделка не стоп — ограничений нет", () => {
  assert.equal(isTpRatioAllowed(3, false), true);
  assert.equal(isTpRatioAllowed(10, false), true);
});

test("isTpRatioAllowed: R/R посчитать не удалось — не блокируем", () => {
  assert.equal(isTpRatioAllowed(null, true), true);
});

// Правило #13: добровольная пауза «поберечь депозит» закрывает входы на два часа.
test("buildVoluntaryPauseBlock: пауза 2 часа с понятной причиной", () => {
  const now = new Date("2026-09-18T10:00:00.000Z");
  const block = buildVoluntaryPauseBlock(now);
  assert.equal(block.type, "voluntary_pause");
  assert.equal(block.until.toISOString(), "2026-09-18T12:00:00.000Z");
  assert.match(block.reason, /пауза 2 часа/);
  // Глобальная блокировка — скрывает форму открытия целиком.
  assert.equal(isGlobalBlock(block), true);
});

test("buildVoluntaryPauseBlock: при нескольких глобальных локах действует самый долгий", () => {
  const now = new Date("2026-09-18T10:00:00.000Z");
  const cooldown = evaluateCooldownBlock(now, new Date("2026-09-18T09:30:00.000Z"), 60, "sl");
  const effective = pickEffectiveBlock([cooldown!, buildVoluntaryPauseBlock(now)]);
  assert.equal(effective?.type, "voluntary_pause");
});

// --- Правило #16 (10.10.2026, расширено 25.10.2026): в ПН и ПТ день закрывает
// одна закрытая сделка — хоть стоп, хоть тейк ---

test("dayStopLimitForDayKey: ПН, ВТ и СБ — один стоп, остальные дни — два", () => {
  // 2026-10-12 — понедельник, 2026-10-13 — вторник, 2026-10-17 — суббота.
  assert.equal(dayStopLimitForDayKey("2026-10-12"), 1);
  assert.equal(dayStopLimitForDayKey("2026-10-13"), 1);
  assert.equal(dayStopLimitForDayKey("2026-10-17"), 1);
  assert.equal(dayStopLimitForDayKey("2026-10-14"), 2); // среда
  assert.equal(dayStopLimitForDayKey("2026-10-15"), 2); // четверг
  assert.equal(dayStopLimitForDayKey("2026-10-18"), 2); // воскресенье
  // Пятница вышла из правила #16 07.12.2026 вместе с возвращением в торговлю: лимит
  // стопов у неё обычный, а день закрывает стоп ПЕРВОЙ сделкой (правило #23).
  assert.equal(dayStopLimitForDayKey("2026-10-16"), 2);
});

test("dayStopLimitForDayKey: битый ключ дня не меняет лимит", () => {
  assert.equal(dayStopLimitForDayKey("не дата"), 2);
});

test("evaluateDailyLimitBlocks: один стоп в понедельник закрывает день", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ sumR: -1, slCount: 1 }),
    CONFIG,
    "2026-10-12",
  );
  const stopBlock = blocks.find((block) => block.type === "daily_stop_losses");
  assert.ok(stopBlock);
  assert.equal(stopBlock.reason, "Стоп в понедельник — на сегодня всё");
});

test("evaluateDailyLimitBlocks: один стоп в пятницу дневной лимит не исчерпывает", () => {
  // С 07.12.2026 пятница — обычный день по лимитам (два стопа); торговлю в ней закрывает
  // стоп ПЕРВОЙ сделкой, и это отдельное правило #23, а не дневной лимит.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-16T10:00:00Z"),
    counters({ sumR: -1, slCount: 1 }),
    CONFIG,
    "2026-10-16",
  );
  assert.equal(blocks.some((block) => block.type === "daily_stop_losses"), false);
});

test("evaluateDailyLimitBlocks: один стоп в обычный день (среда) день не закрывает", () => {
  // 2026-10-14 — среда. До 03.12.2026 этим «обычным днём» в тесте был вторник, но теперь
  // вторник закрывается одним стопом, как суббота.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-14T10:00:00Z"),
    counters({ sumR: -1, slCount: 1 }),
    CONFIG,
    "2026-10-14",
  );
  assert.equal(blocks.some((block) => block.type === "daily_stop_losses"), false);
});

// --- Правило #17 (06.11.2026): в субботу день закрывает один стоп, тейки — нет ---

test("evaluateDailyLimitBlocks: один стоп в субботу закрывает день", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-17T10:00:00Z"),
    counters({ sumR: -1, slCount: 1 }),
    CONFIG,
    "2026-10-17",
  );
  const stopBlock = blocks.find((block) => block.type === "daily_stop_losses");
  assert.ok(stopBlock);
  assert.equal(stopBlock.reason, "Стоп в субботу — на сегодня всё");
});

test("evaluateDailyLimitBlocks: тейк в субботу день не закрывает", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-17T10:00:00Z"),
    counters({ sumR: 2, tpCount: 1 }),
    CONFIG,
    "2026-10-17",
  );
  assert.deepEqual(blocks, []);
});

test("evaluateDailyLimitBlocks: тейк и стоп в субботу закрывают день смешанным раскладом", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-17T10:00:00Z"),
    counters({ sumR: 1, slCount: 1, tpCount: 1 }),
    CONFIG,
    "2026-10-17",
  );
  assert.ok(blocks.some((block) => block.type === "daily_mixed_outcomes"));
  assert.equal(blocks.some((block) => block.type === "daily_take_profits"), false);
});

// --- Правило #17 для вторника (просьба пользователя от 03.12.2026) ---

test("evaluateDailyLimitBlocks: один стоп во вторник закрывает день", () => {
  // 2026-10-13 — вторник. Предлог «во», а не «в»: подпись дня хранится вместе с ним.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-13T10:00:00Z"),
    counters({ sumR: -1, slCount: 1 }),
    CONFIG,
    "2026-10-13",
  );
  const stopBlock = blocks.find((block) => block.type === "daily_stop_losses");
  assert.ok(stopBlock);
  assert.equal(stopBlock.reason, "Стоп во вторник — на сегодня всё");
  assert.ok(stopBlock.reason.length <= 60);
});

test("evaluateDailyLimitBlocks: тейк во вторник закрывает день — как в понедельник", () => {
  // Просьба пользователя от 07.12.2026: с этого дня вторник устроен как понедельник, а не
  // как суббота, — день закрывает любой первый результат, в том числе прибыльный.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-13T10:00:00Z"),
    counters({ sumR: 2, tpCount: 1 }),
    CONFIG,
    "2026-10-13",
  );
  const takeBlock = blocks.find((block) => block.type === "daily_take_profits");
  assert.ok(takeBlock);
  assert.match(takeBlock.reason, /Тейк во вторник/);
  assert.ok(takeBlock.reason.length <= 60);
});

test("evaluateDailyLimitBlocks: два стопа в понедельник — обычный текст, не про день недели", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ slCount: 2 }),
    CONFIG,
    "2026-10-12",
  );
  const stopBlock = blocks.find((block) => block.type === "daily_stop_losses");
  assert.ok(stopBlock);
  assert.match(stopBlock.reason, /2 стопа за день/);
});

test("evaluateDailyLimitBlocks: причина про день недели помещается в плашку", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ slCount: 1 }),
    CONFIG,
    "2026-10-12",
  );
  for (const block of blocks) {
    assert.ok(block.reason.length <= 60, `${block.reason} (${block.reason.length})`);
  }
});

test("dayTakeLimitForDayKey: лимит тейков есть в ПН и ВТ", () => {
  assert.equal(dayTakeLimitForDayKey("2026-10-12"), 1); // понедельник
  assert.equal(dayTakeLimitForDayKey("2026-10-13"), 1); // вторник (с 07.12.2026)
  assert.equal(dayTakeLimitForDayKey("2026-10-16"), null); // пятница (с 07.12.2026)
  assert.equal(dayTakeLimitForDayKey("2026-10-14"), null); // среда
  assert.equal(dayTakeLimitForDayKey("2026-10-18"), null); // воскресенье
  // Суббота (правило #17) ужесточает только стопы — тейки день не закрывают.
  assert.equal(dayTakeLimitForDayKey("2026-10-17"), null);
  assert.equal(dayTakeLimitForDayKey("не дата"), null);
});

test("evaluateDailyLimitBlocks: один тейк в понедельник закрывает день", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ sumR: 1, tpCount: 1 }),
    CONFIG,
    "2026-10-12",
  );
  const takeBlock = blocks.find((block) => block.type === "daily_take_profits");
  assert.ok(takeBlock);
  assert.equal(takeBlock.reason, "Тейк в понедельник — на сегодня достаточно");
  // Именно эта причина и покажется на дашборде: блоки дня истекают одновременно,
  // а pickEffectiveBlock при равенстве оставляет первый.
  assert.equal(pickEffectiveBlock(blocks)?.type, "daily_take_profits");
});

test("evaluateDailyLimitBlocks: тейк в пятницу день больше не закрывает", () => {
  // До 07.12.2026 пятница жила по правилу #16 (любой первый результат закрывал день);
  // вернувшись в торговлю, она получила только правило #23 — стоп первой сделкой.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-16T10:00:00Z"),
    counters({ sumR: 0.9, tpCount: 1 }),
    CONFIG,
    "2026-10-16",
  );
  assert.equal(blocks.some((block) => block.type === "daily_take_profits"), false);
});

test("evaluateDailyLimitBlocks: один тейк в субботу день не закрывает", () => {
  // Суббота осталась единственным днём, где жёстче только лимит стопов (правило #17);
  // вторник ушёл к понедельнику 07.12.2026. 2026-10-17 — суббота.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-17T10:00:00Z"),
    counters({ sumR: 1, tpCount: 1 }),
    CONFIG,
    "2026-10-17",
  );
  assert.equal(blocks.some((block) => block.type === "daily_take_profits"), false);
});

test("evaluateDailyLimitBlocks: второй тейк в понедельник ничего не меняет — день уже закрыт", () => {
  // Второго тейка в ПН быть не должно, но исход можно переразметить в админке —
  // причина остаётся той же, про день недели.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ sumR: 2, tpCount: 2 }),
    CONFIG,
    "2026-10-12",
  );
  const takeBlock = blocks.find((block) => block.type === "daily_take_profits");
  assert.ok(takeBlock);
  assert.equal(takeBlock.reason, "Тейк в понедельник — на сегодня достаточно");
});

test("evaluateDailyLimitBlocks: без ключа дня правило дня недели не действует", () => {
  // Дата та же (понедельник), но ключ не передан: старые вызовы работают как раньше.
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ sumR: 1, tpCount: 1 }),
    CONFIG,
  );
  assert.deepEqual(blocks, []);
});

test("evaluateDailyLimitBlocks: причина про тейк в ПН/ПТ помещается в плашку", () => {
  const blocks = evaluateDailyLimitBlocks(
    new Date("2026-10-12T10:00:00Z"),
    counters({ sumR: 1, tpCount: 1 }),
    CONFIG,
    "2026-10-12",
  );
  for (const block of blocks) {
    assert.ok(block.reason.length <= 60, `${block.reason} (${block.reason.length})`);
  }
});

// --- Правило #19 (06.11.2026): пятница — выходной, торговля закрыта весь день ---

test("buildDayOffBlock: пятница была выходной до 07.12.2026", () => {
  // 2026-12-04 — последняя выходная пятница; 12:00 МСК = 09:00 UTC, сброс в 07:00 МСК.
  const block = buildDayOffBlock(new Date("2026-12-04T09:00:00Z"), "2026-12-04", CONFIG);
  assert.ok(block);
  assert.equal(block.type, "weekday_day_off");
  assert.equal(block.reason, "Пятница — выходной. Сегодня можно отдохнуть");
  assert.deepEqual(block.until, new Date("2026-12-05T04:00:00Z"));
  assert.ok(block.reason.length <= 60);
});

test("buildDayOffBlock: ночь с выходной пятницы на субботу — ещё выходной", () => {
  // 02:00 МСК субботы — торговый день ещё пятничный, ключ дня это и говорит.
  const block = buildDayOffBlock(new Date("2026-12-04T23:00:00Z"), "2026-12-04", CONFIG);
  assert.ok(block);
  assert.deepEqual(block.until, new Date("2026-12-05T04:00:00Z"));
});

test("buildDayOffBlock: пятницы без разрыва в декабре", () => {
  for (const day of ["2026-12-11", "2026-12-18", "2026-12-25", "2027-01-01"]) {
    const block = buildDayOffBlock(new Date(day + "T09:00:00Z"), day, CONFIG);
    assert.ok(block);
    assert.equal(block.until.getTime(), Date.parse(day + "T04:00:00Z") + 86400000);
  }
  assert.ok(buildDayOffBlock(new Date("2026-11-06T09:00:00Z"), "2026-11-06", CONFIG));
});

test("buildDayOffBlock: вторник — выходной с 08.12.2026 (просьба пользователя 07.12)", () => {
  // 2026-12-08 — первый выходной вторник; закрыт до 07:00 МСК среды.
  const block = buildDayOffBlock(new Date("2026-12-08T09:00:00Z"), "2026-12-08", CONFIG);
  assert.ok(block);
  assert.equal(block.type, "weekday_day_off");
  assert.equal(block.reason, "Вторник — выходной. Сегодня можно отдохнуть");
  assert.deepEqual(block.until, new Date("2026-12-09T04:00:00Z"));
  assert.ok(block.reason.length <= 60);
});

test("buildDayOffBlock: вторники до даты включения остаются рабочими", () => {
  // Дата включения нужна календарю: он красит прошлые дни, и без неё все вторники
  // истории стали бы серыми задним числом. 2026-10-13 и 2026-12-01 — вторники.
  assert.equal(buildDayOffBlock(new Date("2026-10-13T09:00:00Z"), "2026-10-13", CONFIG), null);
  assert.equal(buildDayOffBlock(new Date("2026-12-01T09:00:00Z"), "2026-12-01", CONFIG), null);
  // У пятницы свой интервал выходного (06.11–06.12.2026) — октябрьские пятницы рабочие.
  assert.equal(buildDayOffBlock(new Date("2026-10-09T09:00:00Z"), "2026-10-09", CONFIG), null);
});

test("buildDayOffBlock: рабочие дни и битый ключ — null", () => {
  assert.equal(buildDayOffBlock(new Date("2026-12-07T09:00:00Z"), "2026-12-07", CONFIG), null);
  assert.equal(buildDayOffBlock(new Date("2026-12-12T09:00:00Z"), "2026-12-12", CONFIG), null);
  assert.equal(buildDayOffBlock(new Date("2026-12-11T09:00:00Z"), "не дата", CONFIG), null);
});

// --- Правило #22 (18.11.2026): первая сделка дня — тейк ≥ 2R → день закрыт ---

test("правило #22: тейк 2R первой сделкой закрывает день до сброса", () => {
  const block = evaluateFirstTradeStrongTpBlock(
    new Date("2026-11-21T09:00:00Z"),
    { outcome: "tp", resultR: 2.1 },
    CONFIG,
    "2026-11-21",
  );
  assert.ok(block);
  assert.equal(block.type, "first_strong_tp");
  assert.equal(block.reason, "Тейк 2R первой сделкой — на сегодня достаточно");
  // Сброс дня — 07:00 МСК следующего дня (04:00 UTC): «до следующего дня», без выходного.
  assert.deepEqual(block.until, new Date("2026-11-22T04:00:00Z"));
  assert.ok(block.reason.length <= 60);
});

test("правило #22: допуск как у статистики — 1.85R это тоже полный тейк", () => {
  const block = evaluateFirstTradeStrongTpBlock(
    new Date("2026-11-21T09:00:00Z"),
    { outcome: "tp", resultR: 1.85 },
    CONFIG,
    "2026-11-21",
  );
  assert.ok(block);
});

test("правило #22: обычный тейк, стоп или отсутствие сделок день не закрывают", () => {
  const now = new Date("2026-11-21T09:00:00Z");
  const SAT = "2026-11-21";
  assert.equal(evaluateFirstTradeStrongTpBlock(now, { outcome: "tp", resultR: 1 }, CONFIG, SAT), null);
  assert.equal(evaluateFirstTradeStrongTpBlock(now, { outcome: "sl", resultR: -1 }, CONFIG, SAT), null);
  // Исход не «tp» (безубыток с плюсом) — не считается, даже при большом R.
  assert.equal(evaluateFirstTradeStrongTpBlock(now, { outcome: "be", resultR: 2.5 }, CONFIG, SAT), null);
  assert.equal(evaluateFirstTradeStrongTpBlock(now, null, CONFIG, SAT), null);
});

test("СР и ЧТ: первый тейк любого R разрешает продолжить торговлю", () => {
  for (const dayKey of ["2026-12-16", "2026-12-17", "2026-12-23", "2027-01-06"]) {
    const now = new Date(dayKey + "T09:00:00Z");
    for (const resultR of [0.5, 1, 1.8, 2, 3, 5]) {
      const first = { outcome: "tp" as const, resultR };
      assert.equal(evaluateFirstTradeStrongTpBlock(now, first, CONFIG, dayKey), null, dayKey);
      const totals = counters({ sumR: resultR, tpCount: 1 });
      assert.deepEqual(evaluateDailyLimitBlocks(now, totals, CONFIG, dayKey), [], dayKey);
    }
  }
});

test("правило #22: в субботу тейк 2R первой сделкой снова закрывает день (09.12.2026)", () => {
  // Суббота была исключением 05.12–08.12.2026; просьба пользователя от 09.12.2026 —
  // «в субботу если первая сделка закрыта по тейку 2R стоп торговля на день».
  // 2026-11-21 и 2026-12-12 — субботы.
  for (const dayKey of ["2026-11-21", "2026-12-12"]) {
    const block = evaluateFirstTradeStrongTpBlock(
      new Date(`${dayKey}T09:00:00Z`),
      { outcome: "tp", resultR: 2 },
      CONFIG,
      dayKey,
    );
    assert.ok(block, dayKey);
    assert.equal(block.type, "first_strong_tp", dayKey);
  }
  // Тейк меньше 2R в субботу день по-прежнему не закрывает.
  assert.equal(
    evaluateFirstTradeStrongTpBlock(
      new Date("2026-12-12T09:00:00Z"),
      { outcome: "tp", resultR: 1 },
      CONFIG,
      "2026-12-12",
    ),
    null,
  );
});

test("правило #22: в остальные дни и при битом ключе дня закрывает как раньше", () => {
  // Пятница 2026-11-20 — выходной (#19), но само правило #22 в её ключе работает:
  // исключение только для СР и ЧТ.
  for (const dayKey of ["2026-11-16", "2026-11-17", "2026-11-20", "2026-11-22"]) {
    const block = evaluateFirstTradeStrongTpBlock(
      new Date(`${dayKey}T09:00:00Z`),
      { outcome: "tp", resultR: 2.1 },
      CONFIG,
      dayKey,
    );
    assert.ok(block, dayKey);
    assert.equal(block.type, "first_strong_tp", dayKey);
  }
  // Битый ключ дня исключением не считается — правило работает.
  assert.ok(
    evaluateFirstTradeStrongTpBlock(
      new Date("2026-11-18T09:00:00Z"),
      { outcome: "tp", resultR: 2.1 },
      CONFIG,
      "не дата",
    ),
  );
});

// --- Правило #23: стоп первой сделкой закрывает день (ВС с 22.11.2026, ПТ с 07.12.2026) ---

test("правило #23: стоп первой сделкой в воскресенье закрывает день до сброса", () => {
  // 2026-11-29 — воскресенье (уже после отсечки включения); 12:00 МСК = 09:00 UTC.
  const block = evaluateFirstStopClosesDayBlock(
    new Date("2026-11-29T09:00:00Z"),
    { outcome: "sl" },
    CONFIG,
    "2026-11-29",
  );
  assert.ok(block);
  assert.equal(block.type, "first_stop_closes_day");
  assert.equal(block.reason, "Стоп первой сделкой в воскресенье — день закрыт");
  // «На день»: до сброса 07:00 МСК понедельника (04:00 UTC), без дополнительного выходного.
  assert.deepEqual(block.until, new Date("2026-11-30T04:00:00Z"));
  assert.ok(block.reason.length <= 60);
});

test("правило #23: тейк/БУ первой сделкой или отсутствие сделок день не закрывают", () => {
  const now = new Date("2026-11-29T09:00:00Z");
  assert.equal(evaluateFirstStopClosesDayBlock(now, { outcome: "tp" }, CONFIG, "2026-11-29"), null);
  assert.equal(evaluateFirstStopClosesDayBlock(now, { outcome: "be" }, CONFIG, "2026-11-29"), null);
  assert.equal(evaluateFirstStopClosesDayBlock(now, { outcome: "other" }, CONFIG, "2026-11-29"), null);
  assert.equal(evaluateFirstStopClosesDayBlock(now, null, CONFIG, "2026-11-29"), null);
});

test("правило #23: действует только в ВС и ПТ", () => {
  // 2026-11-28 — суббота: там день закрывает любой стоп (правило #17), но не это правило.
  assert.equal(
    evaluateFirstStopClosesDayBlock(
      new Date("2026-11-28T09:00:00Z"),
      { outcome: "sl" },
      CONFIG,
      "2026-11-28",
    ),
    null,
  );
  // 2026-12-10 — четверг: обычный день, первый стоп даёт только час паузы.
  assert.equal(
    evaluateFirstStopClosesDayBlock(
      new Date("2026-12-10T09:00:00Z"),
      { outcome: "sl" },
      CONFIG,
      "2026-12-10",
    ),
    null,
  );
  assert.equal(
    evaluateFirstStopClosesDayBlock(new Date("2026-12-11T09:00:00Z"), { outcome: "sl" }, CONFIG, "не дата"),
    null,
  );
});

test("11 декабря — выходной без дополнительной блокировки за первый стоп", () => {
  const now = new Date("2026-12-11T09:00:00Z");
  assert.equal(evaluateFirstStopClosesDayBlock(now, { outcome: "sl" }, CONFIG, "2026-12-11"), null);
});

test("правило #23: не задним числом — воскресенье до даты включения не считается", () => {
  // 22.11.2026 — воскресенье самого выката: стоп, сделанный до появления правила, не
  // должен закрыть остаток дня (та же логика, что отсечка правил #20/#21).
  assert.equal(
    evaluateFirstStopClosesDayBlock(
      new Date("2026-11-22T09:00:00Z"),
      { outcome: "sl" },
      CONFIG,
      "2026-11-22",
    ),
    null,
  );
});

// --- Правило #24 (07.12.2026): в день «одного результата» закрытие не по плану тоже закрывает ---

/** 2026-12-07 — понедельник, 2026-12-10 — четверг, 2026-12-13 — воскресенье. */
const MONDAY = "2026-12-07";

test("правило #24: сделка, закрытая вручную в понедельник, закрывает день", () => {
  const block = evaluateWeekdayOffPlanCloseBlock(
    new Date(`${MONDAY}T09:00:00Z`),
    { outcome: "other", offPlan: true },
    CONFIG,
    MONDAY,
  );
  assert.ok(block);
  assert.equal(block.type, "weekday_off_plan_close");
  assert.equal(block.reason, "Сделка закрыта не по плану — на сегодня всё");
  // Закрыт только этот день: сброс в 07:00 МСК вторника (04:00 UTC).
  assert.deepEqual(block.until, new Date("2026-12-08T04:00:00Z"));
  assert.ok(block.reason.length <= 60);
});

test("правило #24: безубыток вне плана тоже закрывает день, плановый стоп в БУ — нет", () => {
  const now = new Date(`${MONDAY}T09:00:00Z`);
  // Закрыла руками в ноль — исход «be», но сделка всё равно состоялась.
  assert.ok(evaluateWeekdayOffPlanCloseBlock(now, { outcome: "be", offPlan: true }, CONFIG, MONDAY));
  // Стоп, доехавший до безубытка: закрыт планом, и это правило его не касается — день
  // закрывают дневные лимиты по своим счётчикам.
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(now, { outcome: "be", offPlan: false }, CONFIG, MONDAY),
    null,
  );
});

test("правило #24: тейк и стоп остаются за дневными лимитами, сделок нет — блока нет", () => {
  const now = new Date(`${MONDAY}T09:00:00Z`);
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(now, { outcome: "tp", offPlan: true }, CONFIG, MONDAY),
    null,
  );
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(now, { outcome: "sl", offPlan: true }, CONFIG, MONDAY),
    null,
  );
  assert.equal(evaluateWeekdayOffPlanCloseBlock(now, null, CONFIG, MONDAY), null);
});

test("правило #24: действует только в дни «одного результата»", () => {
  const offPlan = { outcome: "other" as const, offPlan: true };
  // Четверг и воскресенье — обычные дни: закрытие вне плана торговлю там не обрывает.
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(new Date("2026-12-10T09:00:00Z"), offPlan, CONFIG, "2026-12-10"),
    null,
  );
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(new Date("2026-12-13T09:00:00Z"), offPlan, CONFIG, "2026-12-13"),
    null,
  );
  // Суббота живёт по правилу #17 (день закрывает только стоп) — тоже не наш случай.
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(new Date("2026-12-12T09:00:00Z"), offPlan, CONFIG, "2026-12-12"),
    null,
  );
  // Вторник — день «одного результата», правило на него распространяется (сейчас он
  // выходной, и до этой проверки дело не доходит, но правило останется верным, если
  // выходной снимут).
  assert.ok(
    evaluateWeekdayOffPlanCloseBlock(new Date("2026-12-15T09:00:00Z"), offPlan, CONFIG, "2026-12-15"),
  );
  assert.equal(
    evaluateWeekdayOffPlanCloseBlock(new Date(`${MONDAY}T09:00:00Z`), offPlan, CONFIG, "не дата"),
    null,
  );
});

/** Момент по московскому времени (UTC+3, как CONFIG.tzOffsetMinutes). */
function msk(iso: string): Date {
  return new Date(`${iso}+03:00`);
}

test("правило #25: «Гулять» закрывает торговлю до конца торгового дня (07:00)", () => {
  for (const at of ["2026-12-10T08:00:00", "2026-12-10T16:59:00", "2026-12-10T21:00:00"]) {
    const block = buildSelfDayOffBlock("walk", msk(at), CONFIG);
    assert.equal(block.type, "walk", at);
    assert.equal(block.until.toISOString(), msk("2026-12-11T07:00:00").toISOString(), at);
    assert.match(block.reason, /время немного побыть вне рынка/);
  }
  // Ночь до 07:00 — тот же торговый день: «Гулять» в 02:00 закрывает до 07:00 этого утра.
  const night = buildSelfDayOffBlock("walk", msk("2026-12-11T02:00:00"), CONFIG);
  assert.equal(night.until.toISOString(), msk("2026-12-11T07:00:00").toISOString());
});

test("правило #25: «Валерьянка» до 17:00 — только сегодня (в т.ч. окно 13:00–17:00)", () => {
  for (const at of ["2026-12-10T07:00:00", "2026-12-10T12:59:00", "2026-12-10T13:00:00", "2026-12-10T16:59:59"]) {
    const block = buildSelfDayOffBlock("valerian", msk(at), CONFIG);
    assert.equal(block.type, "valerian", at);
    assert.equal(block.until.toISOString(), msk("2026-12-11T07:00:00").toISOString(), at);
    assert.match(block.reason, /Прислушайся к себе/, at);
  }
});

test("правило #25: «Валерьянка» с 17:00 и ночью — сегодня и весь завтрашний день", () => {
  for (const at of ["2026-12-10T17:00:00", "2026-12-10T23:30:00", "2026-12-11T02:00:00", "2026-12-11T06:59:00"]) {
    const block = buildSelfDayOffBlock("valerian", msk(at), CONFIG);
    // Торговый день 10.12 кончается в 07:00 11.12, завтрашний — в 07:00 12.12.
    assert.equal(block.until.toISOString(), msk("2026-12-12T07:00:00").toISOString(), at);
    assert.match(block.reason, /Прислушайся к себе/, at);
  }
});

test("ВС: один стоп или тейк любого размера закрывает день независимо от номера сделки", () => {
  const day = "2026-12-13";
  const now = new Date(day + "T11:00:00Z");
  for (const sumR of [0.2, 1, 2, 3, -1]) {
    const win = sumR > 0;
    const blocks = evaluateDailyLimitBlocks(now, counters({
      sumR, tpCount: win ? 1 : 0, slCount: win ? 0 : 1,
    }), CONFIG, day);
    assert.deepEqual(blocks.map(b => b.type), [win ? "daily_take_profits" : "daily_stop_losses"]);
    assert.equal(blocks[0]?.until.toISOString(), "2026-12-14T04:00:00.000Z");
  }
  assert.deepEqual(evaluateDailyLimitBlocks(now, counters({ sumR: 0 }), CONFIG, day), []);
  assert.equal(evaluateFirstStopClosesDayBlock(now, { outcome: "sl" }, CONFIG, day), null);
});

for (const dayKey of ["2026-12-16", "2026-12-17", "2026-12-23", "2026-12-24"]) {
  test(dayKey + ": только два последовательных стопа, дневной лимит R независим", () => {
    const now = new Date(dayKey + "T12:00:00Z");
    function blocks(outcomes: DailyLimitCounters["outcomes"], sumR = 0) {
      return evaluateDailyLimitBlocks(now, {
        sumR, outcomes,
        slCount: outcomes.filter(o => o === "sl").length,
        tpCount: outcomes.filter(o => o === "tp").length,
      }, CONFIG, dayKey).map(b => b.type);
    }
    assert.deepEqual(blocks(["sl", "tp"]), []);
    assert.deepEqual(blocks(["tp", "sl"]), []);
    assert.deepEqual(blocks(["sl", "tp", "sl"]), []);
    assert.deepEqual(blocks(["sl", "be", "sl"]), []);
    assert.deepEqual(blocks(["sl", "other", "sl"]), []);
    assert.deepEqual(blocks(["sl", "sl"]), ["daily_stop_losses"]);
    assert.deepEqual(blocks(["tp", "sl", "sl"]), ["daily_stop_losses"]);
    assert.deepEqual(blocks(["sl", "tp", "sl"], -2), ["daily_loss"]);
  });
}

test("четверг: любая пара соседних тейков 2R и 3R закрывает день до сброса", () => {
  const now = new Date("2026-12-17T23:00:00Z"); // 02:00 пятницы по Минску
  const tp = (resultR: number, rrPreset: string | null = null) =>
    ({ outcome: "tp" as const, resultR, rrPreset });
  for (const a of [2, 3]) {
    for (const b of [2, 3]) {
      const pair = [tp(a, "1/" + a), tp(b, "1/" + b)];
      const block = evaluateThursdayTakes(now, "2026-12-17", [tp(1), ...pair], CONFIG);
      assert.equal(block?.type, "daily_take_profits");
      assert.equal(block?.until.toISOString(), "2026-12-18T04:00:00.000Z");
      assert.equal(evaluateThursdayTakes(now, "2026-12-16", pair, CONFIG), null);
    }
  }
  assert.ok(evaluateThursdayTakes(now, "2026-12-24", [tp(1.8, "1/2"), tp(2.8, "1/3")], CONFIG));
  assert.equal(evaluateThursdayTakes(now, "2026-12-17", [tp(2)], CONFIG), null);
  for (const middle of [tp(1), tp(1.9, "1/1.9"), tp(4), tp(1.79),
    ...(["sl", "be", "other"] as const).map(outcome => ({ ...tp(2), outcome }))]) {
    assert.equal(evaluateThursdayTakes(now, "2026-12-17", [tp(2), middle, tp(3)], CONFIG), null);
  }
});

test("четверг: тейк 2R/3R первой сделкой и стоп второй закрывают день до 07:00", () => {
  const now = new Date("2026-12-17T23:00:00Z");
  const stop = { outcome: "sl", resultR: -1, rrPreset: "1/2" } as const;
  const take = (r: number, actual = r) => ({ outcome: "tp" as const, resultR: actual, rrPreset: `1/${r}` });
  const check = (results: Parameters<typeof evaluateThursdayTakes>[2]) =>
    evaluateThursdayTakes(now, "2026-12-17", results, CONFIG);
  for (const first of [take(2), take(3), take(2, 1.8), take(3, 2.8)]) {
    const block = check([first, stop]);
    assert.equal(block?.type, "daily_mixed_outcomes");
    assert.equal(block?.until.toISOString(), "2026-12-18T04:00:00.000Z");
    assert.equal(check([stop, first]), null);
    assert.equal(check([take(1), first, stop]), null);
    assert.equal(check([first, stop, take(1)]), null);
    assert.equal(check([first, { ...stop, outcome: "be" }]), null);
    assert.equal(evaluateThursdayTakes(now, "2026-12-16", [first, stop], CONFIG), null);
  }
  for (const first of [take(1), take(1.9), take(2, 1.79), take(4)]) {
    assert.equal(check([first, stop]), null);
  }
});

test("ВС: достаточно убыточной среды или четверга этой недели, сброс в 07:00 понедельника", () => {
  const sunday = "2026-12-20";
  const now = new Date("2026-12-21T03:59:59Z");
  const wed = "2026-12-16", thu = "2026-12-17";
  for (const days of [[wed], [thu], [wed, thu]]) {
    const block = buildDayOffBlock(now, sunday, CONFIG, new Set(days));
    assert.equal(block?.type, "weekday_day_off");
    assert.equal(block?.until.toISOString(), "2026-12-21T04:00:00.000Z");
    assert.equal(buildDayOffBlock(now, "2026-12-21", CONFIG, new Set(days)), null);
  }
  for (const days of [[], ["2026-12-09", "2026-12-10"], ["2026-12-19"]]) {
    assert.equal(buildDayOffBlock(now, sunday, CONFIG, new Set(days)), null);
  }
  assert.equal(buildDayOffBlock(now, "2026-12-13", CONFIG, new Set(["2026-12-09"])), null);
});
