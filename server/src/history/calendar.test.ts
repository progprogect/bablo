import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarCheckDays, buildTradingCalendar, daysInMonth, type CalendarTradeInput } from "./calendar.js";

const SETTINGS = { resetHour: 7, tzOffsetMinutes: 180 };

/** Закрытая сделка: день и локальное время закрытия (МСК), исход и R. */
function trade(input: {
  day: string;
  hourLocal?: number;
  closeReason?: string;
  resultR: number;
  intuitiveOutcome?: string | null;
}): CalendarTradeInput {
  const hour = input.hourLocal ?? 12;
  const closedAt = new Date(`${input.day}T${String(hour).padStart(2, "0")}:00:00+03:00`);
  return {
    closedAt,
    closeReason: input.closeReason ?? (input.resultR >= 0 ? "tp" : "sl"),
    entryPrice: 100,
    slPrice: 90,
    side: "long",
    resultR: input.resultR,
    intuitiveOutcome: input.intuitiveOutcome ?? null,
  };
}

function calendar(trades: CalendarTradeInput[], todayKey = "2026-12-31") {
  return buildTradingCalendar({ year: 2026, month: 12, trades, todayKey, settings: SETTINGS });
}

function dayOf(days: ReturnType<typeof calendar>, day: number) {
  return days.find((item) => item.day === day);
}

test("календарь: длина месяца и дни недели", () => {
  assert.equal(daysInMonth(2026, 12), 31);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2028, 2), 29); // високосный

  const days = calendar([]);
  assert.equal(days.length, 31);
  // 01.12.2026 — вторник (2), 03.12 — четверг (4), 06.12 — воскресенье (0).
  assert.equal(dayOf(days, 1)?.weekday, 2);
  assert.equal(dayOf(days, 3)?.weekday, 4);
  assert.equal(dayOf(days, 6)?.weekday, 0);
});

test("календарь: R дня — сумма сделок этого дня, день без сделок пустой", () => {
  const days = calendar([
    trade({ day: "2026-12-01", resultR: 2 }),
    trade({ day: "2026-12-01", resultR: -1 }),
    trade({ day: "2026-12-02", resultR: -1 }),
  ]);
  assert.equal(dayOf(days, 1)?.r, 1);
  assert.equal(dayOf(days, 1)?.trades, 2);
  assert.equal(dayOf(days, 2)?.r, -1);
  // Пустой день — null, а не 0: «не торговали» и «вышли в ноль» это разные вещи.
  assert.equal(dayOf(days, 7)?.r, null);
  assert.equal(dayOf(days, 7)?.trades, 0);
});

test("календарь: ночная сделка принадлежит вчерашнему торговому дню", () => {
  // 02.12 в 02:00 МСК — торговый день ещё первого декабря (сброс в 07:00).
  const days = calendar([trade({ day: "2026-12-02", hourLocal: 2, resultR: 3 })]);
  assert.equal(dayOf(days, 1)?.r, 3);
  assert.equal(dayOf(days, 2)?.r, null);
});

test("23 ноября 2026: подтверждённый итог +1R учитывается в ноябре один раз", () => {
  const day = "2026-11-23";
  const november = (trades: CalendarTradeInput[]) =>
    buildTradingCalendar({ year: 2026, month: 11, todayKey: "2026-12-01", settings: SETTINGS, trades });
  const marked = trade({ day, closeReason: "external", intuitiveOutcome: "tp", resultR: 0.44 });
  for (const row of [marked, trade({ day, resultR: 1 })]) {
    const days = november([row, trade({ day: "2026-11-22", resultR: -1 })]);
    assert.equal(dayOf(days, 23)?.r, 1);
    assert.equal(dayOf(days, 23)?.trades, 1);
    assert.equal(dayOf(days, 22)?.r, -1);
    assert.equal(days.reduce((sum, item) => sum + (item.r ?? 0), 0), 0);
  }
  assert.equal(dayOf(november([]), 23)?.r, null);
  assert.equal(dayOf(november([{ ...marked, statsExcluded: true }]), 23)?.r, null);
});

test("24 декабря 2026: подтверждённый итог −1R виден и без сделки этого дня", () => {
  // Просьба пользователя от 31.12.2026: сделки 24.12 в приложении нет, а в календаре
  // день должен быть −1R. Соседние дни считаются по сделкам как обычно.
  const days = calendar([
    trade({ day: "2026-12-23", resultR: 1 }),
    trade({ day: "2026-12-30", resultR: -1 }),
  ]);
  assert.equal(dayOf(days, 24)?.r, -1);
  assert.equal(dayOf(days, 24)?.trades, 0);
  assert.equal(dayOf(days, 24)?.dayOff, false);
  assert.equal(dayOf(days, 23)?.r, 1);
  assert.equal(dayOf(days, 30)?.r, -1);
  // В сумму месяца итог входит один раз.
  assert.equal(days.reduce((sum, item) => sum + (item.r ?? 0), 0), -1);
  // Даже если в тот день появится сделка, в календаре остаётся подтверждённый итог.
  assert.equal(dayOf(calendar([trade({ day: "2026-12-24", resultR: 2 })]), 24)?.r, -1);
});

test("13 декабря: интуитивные закрытия сохраняют день с 0R независимо от отметки", () => {
  const day = "2026-12-13";
  for (const closeReason of ["manual", "external"]) {
    for (const intuitiveOutcome of [null, "tp", "sl"]) {
      const row = trade({ day, closeReason, resultR: 0.5, intuitiveOutcome });
      const result = dayOf(calendar([row]), 13);
      assert.equal(result?.r, 0);
      assert.equal(result?.trades, 1);
      assert.equal(result?.dayOff, false);
    }
  }
});

test("календарь: в смешанном дне учитывается только обычная сделка", () => {
  const day = "2026-12-13";
  const days = calendar([
    trade({ day, closeReason: "external", resultR: -0.5 }),
    trade({ day, resultR: 2 }),
  ]);
  assert.equal(dayOf(days, 13)?.r, 2);
  assert.equal(dayOf(days, 13)?.trades, 2);
});

test("9 декабря: явная корректировка тейка TIA из миграции 0028 даёт +2R", () => {
  for (const closeReason of ["manual", "external"]) {
    const tia = trade({ day: "2026-12-09", resultR: 1.89, closeReason, intuitiveOutcome: "tp" });
    const night = { ...trade({ day: "2026-12-10", hourLocal: 5, resultR: 1 }), statsExcluded: true };
    const corrected = { ...tia, statsRrPreset: "1/2" };
    const day = dayOf(calendar([corrected, night]), 9);
    assert.equal(day?.r, 2);
    assert.equal(day?.trades, 1);
    assert.equal(dayOf(calendar([{ ...corrected, statsExcluded: true }]), 9)?.r, null);
    for (const statsRrPreset of [null, "none", "invalid"]) {
      assert.equal(dayOf(calendar([{ ...tia, statsRrPreset }, night]), 9)?.r, 0);
    }
  }
});

test("9 декабря: почти 2R и исключённый ночной шорт дают +2R", () => {
  for (const closeReason of ["manual", "external"]) {
    const days = calendar([
      trade({ day: "2026-12-09", resultR: 1.96, closeReason }),
      { ...trade({ day: "2026-12-10", hourLocal: 5, resultR: 1 }), statsExcluded: true },
    ]);
    assert.equal(dayOf(days, 9)?.r, 2);
    assert.equal(dayOf(days, 9)?.trades, 1);
  }
});

test("календарь: все пятницы декабря выходные", () => {
  const days = calendar([]);
  assert.equal(dayOf(days, 4)?.dayOff, true);
  assert.equal(dayOf(days, 11)?.dayOff, true);
  assert.equal(dayOf(days, 18)?.dayOff, true);
  assert.equal(dayOf(days, 3)?.dayOff, false);

  // Сентябрь 2026 — до правила #19 (06.11.2026): пятницы там обычные дни без сделок.
  const september = buildTradingCalendar({
    year: 2026,
    month: 9,
    trades: [],
    todayKey: "2026-12-31",
    settings: SETTINGS,
  });
  assert.equal(september.find((item) => item.day === 4)?.dayOff, false); // пятница
});

test("календарь: вторник серый с даты включения, до неё — обычный день", () => {
  // Просьба пользователя от 07.12.2026: вторник стал выходным с 08.12. В декабре
  // вторники — 1, 8, 15, 22, 29.
  const days = calendar([]);
  assert.equal(dayOf(days, 1)?.dayOff, false);
  assert.equal(dayOf(days, 8)?.dayOff, true);
  assert.equal(dayOf(days, 15)?.dayOff, true);
  assert.equal(dayOf(days, 29)?.dayOff, true);

  // Октябрь — до включения: вторники там обычные дни без сделок.
  const october = buildTradingCalendar({
    year: 2026,
    month: 10,
    trades: [],
    todayKey: "2026-12-31",
    settings: SETTINGS,
  });
  assert.equal(october.find((item) => item.day === 13)?.dayOff, false); // вторник
});

test("календарь: день со сделками не бывает выходным", () => {
  // Если в пятницу сделка всё же была (закрыта мимо приложения), серым её не красим:
  // факт сильнее расчёта.
  const days = calendar([trade({ day: "2026-12-04", resultR: 1 })]);
  assert.equal(dayOf(days, 4)?.dayOff, false);
  assert.equal(dayOf(days, 4)?.r, 1);
});

test("календарь: выходной за серию стопов виден серым", () => {
  // Правило #21: 07.12 (пн) закрылся стопом, 08.12 (вт) открылся стопом → 08.12 закрыт,
  // а 09.12 (ср) — выходной.
  const days = calendar([
    trade({ day: "2026-12-07", resultR: 1 }),
    trade({ day: "2026-12-07", hourLocal: 18, resultR: -1 }),
    trade({ day: "2026-12-08", resultR: -1 }),
  ]);
  assert.equal(dayOf(days, 9)?.dayOff, true);
  assert.equal(dayOf(days, 8)?.dayOff, false); // сам день срабатывания — торговый, со стопом
  assert.equal(dayOf(days, 8)?.r, -1);
});

test("календарь: пятница разрывает серию, суббота и воскресенье могут начать новую", () => {
  const trades = [
    trade({ day: "2026-12-03", resultR: -1 }),
    trade({ day: "2026-12-05", resultR: -1 }),
  ];
  const days = calendar(trades);
  assert.equal(dayOf(days, 4)?.dayOff, true);
  assert.equal(dayOf(days, 6)?.dayOff, false);
  trades.push(trade({ day: "2026-12-06", resultR: -1 }));
  assert.equal(dayOf(calendar(trades), 7)?.dayOff, true);
});

test("календарь: выходной за серию не назначается на четверг", () => {
  // Та же серия, сдвинутая на день: срабатывание 09.12 (ср) — выходной пришёлся бы на
  // четверг 10.12, а четверг торгуем всегда (просьба от 03.12.2026).
  const days = calendar([
    trade({ day: "2026-12-08", resultR: 1 }),
    trade({ day: "2026-12-08", hourLocal: 18, resultR: -1 }),
    trade({ day: "2026-12-09", resultR: -1 }),
  ]);
  assert.equal(dayOf(days, 10)?.dayOff, false);
});

test("календарь: будущие дни помечены, прошедшие — нет", () => {
  const days = calendar([], "2026-12-03");
  assert.equal(dayOf(days, 2)?.future, false);
  assert.equal(dayOf(days, 3)?.future, false);
  assert.equal(dayOf(days, 4)?.future, true);
  // Выходной будущей пятницы известен заранее — он не зависит от сделок.
  assert.equal(dayOf(days, 4)?.dayOff, true);
});

test("календарь: сделка «не учитывается» — вне R дня, но в сериях остаётся", () => {
  // trades.stats_excluded (просьба пользователя от 10.12.2026). 09.12: тейк +2R днём и
  // исключённый ночной тейк 10.12 в 05:00 МСК (торговый день ещё 09.12).
  const days = calendar([
    trade({ day: "2026-12-09", resultR: 2 }),
    { ...trade({ day: "2026-12-10", hourLocal: 5, resultR: 1 }), statsExcluded: true },
  ]);
  assert.equal(dayOf(days, 9)?.r, 2);
  assert.equal(dayOf(days, 9)?.trades, 1);

  // День, где была только исключённая сделка, — без суммы, но и не выходной: сделка
  // была, правила её видят.
  const only = calendar([{ ...trade({ day: "2026-12-02", resultR: 1 }), statsExcluded: true }]);
  assert.equal(dayOf(only, 2)?.r, null);
  assert.equal(dayOf(only, 2)?.trades, 0);
  assert.equal(dayOf(only, 2)?.dayOff, false);

  // Серия стопов (#21) видит исключённый стоп так же, как риск-движок: 07.12 закрылся
  // стопом, 08.12 открылся исключённым стопом → 09.12 выходной.
  const streak = calendar([
    trade({ day: "2026-12-07", hourLocal: 18, resultR: -1 }),
    { ...trade({ day: "2026-12-08", resultR: -1 }), statsExcluded: true },
  ]);
  assert.equal(dayOf(streak, 9)?.dayOff, true);
  assert.equal(dayOf(streak, 8)?.r, null);
});

test("ВС на границе года учитывает среду и четверг декабря только своей недели", () => {
  assert.deepEqual(calendarCheckDays(2027, 1).slice(0, 2), ["2026-12-30", "2026-12-31"]);
  const days = buildTradingCalendar({
    year: 2027, month: 1, todayKey: "2027-01-01", settings: SETTINGS, trades: [],
    losingDays: new Set(["2026-12-31"]),
  });
  assert.equal(dayOf(days, 3)?.dayOff, true);
  assert.equal(dayOf(days, 10)?.dayOff, false);
});

test("Условный вторник в календаре зависит от завершённого ПН, прошлые выходные сохранены", () => {
  const days = (todayKey: string, profit: boolean) => buildTradingCalendar({
    year: 2026, month: 12, trades: [], todayKey, settings: SETTINGS,
    winningDays: new Set(profit ? ["2026-12-21", "2026-12-28"] : []),
  });
  assert.equal(dayOf(days("2026-12-28", false), 29)?.dayOff, false);
  assert.equal(dayOf(days("2026-12-29", false), 29)?.dayOff, true);
  assert.equal(dayOf(days("2026-12-29", true), 29)?.dayOff, false);
  assert.equal(dayOf(days("2026-12-29", true), 22)?.dayOff, true);
  assert.ok(calendarCheckDays(2027, 6).includes("2027-05-31"));
});
