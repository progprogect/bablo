import { test } from "node:test";
import assert from "node:assert/strict";
import { applyDayOffNotice, buildDayNotices, type HourBlockForNotice } from "./dayNotices.js";

/** Таймзона и час сброса риск-плана по умолчанию — МСК (UTC+3), 07:00. */
const TZ = 180;
const RESET_HOUR = 7;

/** Момент «локальные часы:минуты» октябрьского дня 2026 года в реальном UTC. */
function atLocal(day: number, hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 9, day, hour, minute) - TZ * 60_000);
}

/**
 * То же для ДЕКАБРЯ 2026: выходные дни недели включались по дате (risk/limits.ts), и
 * октябрьские пятницы с вторниками по правилам тех дней ещё рабочие. 01.12.2026 —
 * вторник, 04.12 — пятница, 07.12 — понедельник.
 */
function atDecember(day: number, hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 11, day, hour, minute) - TZ * 60_000);
}

function decemberNotices(now: Date) {
  return buildDayNotices({ now, resetHour: RESET_HOUR, tzOffsetMinutes: TZ, hourBlocks: [] });
}

function notices(now: Date, hourBlocks: HourBlockForNotice[] = []) {
  return buildDayNotices({ now, resetHour: RESET_HOUR, tzOffsetMinutes: TZ, hourBlocks });
}

function ids(now: Date, hourBlocks: HourBlockForNotice[] = []): string[] {
  return notices(now, hourBlocks).map((notice) => notice.id);
}

test("день недели: в понедельник предупреждение про один результат", () => {
  const monday = notices(atLocal(5, 12))[0];
  assert.equal(monday?.id, "weekday");
  assert.equal(monday?.title, "Сегодня понедельник");
  assert.equal(monday?.detail, "Стоп или тейк — и день закрыт. Выбирай вход придирчивее");
});

test("выходной: в пятницу одна карточка — про выходной", () => {
  // Правило #19: пятница закрыта целиком, поэтому карточка «один результат» (#16) в этот
  // день не показывается — она намекала бы на то, что в остальное время торговать можно.
  const friday = decemberNotices(atDecember(4, 12));
  assert.deepEqual(
    friday.map((notice) => notice.id),
    ["day-off"],
  );
  assert.equal(friday[0]?.title, "Пятница — выходной");
  assert.equal(friday[0]?.detail, "Отдых — часть плана: можно выдохнуть и заняться своим");
});

test("день недели: в субботу предупреждение про стоп, а не про любой результат", () => {
  // Правило #17: тейки субботу не закрывают, и обещать обратное нельзя.
  const saturday = notices(atLocal(10, 12))[0];
  assert.equal(saturday?.id, "weekday");
  assert.equal(saturday?.title, "Сегодня суббота");
  assert.equal(saturday?.detail, "Стоп — и день закрыт. Выбирай вход придирчивее");
});

test("выходной: с 08.12.2026 вторник — выходной, и карточка у него одна", () => {
  // Просьба пользователя от 07.12.2026. За четыре дня до этого вторник закрывался одним
  // стопом, за день — любым первым результатом; теперь торговли в нём нет вовсе, поэтому
  // карточка правила #16 уступает место карточке выходного.
  const tuesday = decemberNotices(atDecember(8, 12));
  assert.deepEqual(
    tuesday.map((notice) => notice.id),
    ["day-off"],
  );
  assert.equal(tuesday[0]?.title, "Вторник — выходной");
  assert.equal(tuesday[0]?.detail, "Отдых — часть плана: можно выдохнуть и заняться своим");
});

test("день недели: вторники до даты включения — обычная карточка правила #16", () => {
  // 2026-10-06 — вторник: по правилам того времени день закрывал любой первый результат.
  const tuesday = notices(atLocal(6, 12))[0];
  assert.equal(tuesday?.id, "weekday");
  assert.equal(tuesday?.title, "Сегодня вторник");
  assert.equal(tuesday?.detail, "Стоп или тейк — и день закрыт. Выбирай вход придирчивее");
});

test("закрытый час: карточки про 11:00 нет ни в выходную пятницу, ни в рабочие дни", () => {
  // Правило #18 осталось в коде, но в выходную пятницу недостижимо (правило #19), а в
  // другие дни закрытых часов правилами нет.
  for (const day of [9, 5, 6, 10]) {
    assert.equal(
      notices(atLocal(day, 12)).some((notice) => notice.id === "closed-hour:11"),
      false,
      `день ${day}`,
    );
  }
});

test("день недели: в остальные дни предупреждения нет", () => {
  // 7 — среда, 8 — четверг, 11 — воскресенье. Вторника (6) здесь больше нет: с
  // 03.12.2026 он закрывается одним стопом и получил свою карточку.
  for (const day of [7, 8, 11]) {
    assert.deepEqual(ids(atLocal(day, 12)), [], `день ${day}`);
  }
});

test("день недели: ночь после пятницы — ещё пятница, день сбрасывается в 07:00", () => {
  // 2026-12-05 — суббота: до 07:00 торговый день ещё пятничный (та пятница выходная).
  assert.equal(decemberNotices(atDecember(5, 2))[0]?.title, "Пятница — выходной");
  assert.equal(decemberNotices(atDecember(5, 8))[0]?.title, "Сегодня суббота");
});

test("11 декабря — пятница с уведомлением о выходном", () => {
  assert.equal(decemberNotices(atDecember(11, 12))[0]?.id, "day-off");
});

test("час: в последний день блокировки — уведомление с датой открытия", () => {
  // Срок истекает 14.10 в 14:32, значит 14.10 в 9:00 час ещё закрыт — это последний раз.
  const notice = notices(atLocal(14, 10), [{ hour: 9, endsAt: atLocal(14, 14, 32) }])[0];
  assert.equal(notice?.id, "hour-open:9");
  assert.equal(notice?.title, "9:00 закрыт последний день");
  assert.match(notice?.detail ?? "", /^С 15\.10 торговать в 9:00 снова можно/);
});

test("час: в первый свободный день — уведомление, что час снова открыт", () => {
  const notice = notices(atLocal(15, 10), [{ hour: 9, endsAt: atLocal(14, 14, 32) }])[0];
  assert.equal(notice?.id, "hour-open:9");
  assert.equal(notice?.title, "9:00 снова открыт");
  assert.match(notice?.detail ?? "", /с сегодня, 15\.10/);
});

test("час: на следующий день после открытия уведомления уже нет", () => {
  // 13.10 — последний закрытый день, 14.10 — первый свободный, 15.10 — уже тишина
  // (все три дня не ПН и не ПТ, чтобы не мешалось предупреждение дня недели).
  assert.deepEqual(ids(atLocal(15, 10), [{ hour: 9, endsAt: atLocal(13, 14, 32) }]), []);
});

/** Уведомления про открытие часов — без карточек дня недели, которые идут выше. */
function hourIds(now: Date, hourBlocks: HourBlockForNotice[]): string[] {
  return ids(now, hourBlocks).filter((id) => id.startsWith("hour-open:"));
}

test("час: до последнего дня блокировки молчим", () => {
  assert.deepEqual(hourIds(atLocal(13, 10), [{ hour: 9, endsAt: atLocal(14, 14, 32) }]), []);
});

test("час: срок истёк раньше самого часа — последним был вчерашний", () => {
  // Срок истекает 14.10 в 14:32, час 16:00 в этот день уже свободен: последний закрытый
  // раз — 13.10, первый свободный день — 14.10.
  const block = [{ hour: 16, endsAt: atLocal(14, 14, 32) }];
  const hourNotice = (now: Date) =>
    notices(now, block).find((notice) => notice.id === "hour-open:16");
  assert.equal(hourNotice(atLocal(13, 10))?.title, "16:00 закрыт последний день");
  assert.equal(hourNotice(atLocal(14, 10))?.title, "16:00 снова открыт");
});

test("час: ночь принадлежит вчерашнему торговому дню", () => {
  const block = [{ hour: 9, endsAt: atLocal(14, 14, 32) }];
  // 15.10 в 02:00 — ещё торговый день 14.10, то есть последний день блокировки.
  assert.equal(notices(atLocal(15, 2), block)[0]?.title, "9:00 закрыт последний день");
});

test("час закрыли заново — об открытии не сообщаем, срок задаёт последняя блокировка", () => {
  const blocks = [
    { hour: 9, endsAt: atLocal(14, 14, 32) },
    { hour: 9, endsAt: atLocal(21, 14, 32) },
  ];
  assert.deepEqual(ids(atLocal(15, 10), blocks), []);
  assert.equal(notices(atLocal(21, 10), blocks)[0]?.title, "9:00 закрыт последний день");
});

test("порядок: день недели первым, часы — по возрастанию", () => {
  const blocks = [
    { hour: 18, endsAt: atLocal(12, 14, 32) },
    { hour: 9, endsAt: atLocal(12, 14, 32) },
  ];
  assert.deepEqual(ids(atLocal(12, 10), blocks), ["weekday", "hour-open:9", "hour-open:18"]);
});

test("окна блокировки уведомлений не дают — только часы", () => {
  assert.deepEqual(ids(atLocal(7, 12)), []);
});

test("воскресный выходной заменяет обычное предупреждение, отмена возвращает его", () => {
  const sunday = decemberNotices(atDecember(20, 12));
  assert.deepEqual(applyDayOffNotice(sunday, true).map(n => n.id), ["day-off"]);
  assert.deepEqual(applyDayOffNotice(sunday, false).map(n => n.id), ["weekday"]);
  assert.deepEqual(applyDayOffNotice(decemberNotices(atDecember(18, 12)), false), []);
});

test("Во вторник на дашборде либо правило одной сделки, либо одна карточка выходного", () => {
  const notices = decemberNotices(atDecember(29, 12));
  const open = applyDayOffNotice(notices, false);
  assert.equal(open.length, 1);
  assert.match(open[0]!.detail, /Одна сделка.*WLD/);
  const off = applyDayOffNotice(notices, true);
  assert.equal(off.length, 1);
  assert.equal(off[0]?.title, "Вторник — выходной");
  assert.match(off[0]!.detail, /Понедельник/);
});
