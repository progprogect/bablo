import { test } from "node:test";
import assert from "node:assert/strict";
import type { Guide } from "../../../shared/preparation.js";
import { preparationStatus, canConfirm, validGuide, imageIds } from "./logic.js";

const config = { resetHour: 7, tzOffsetMinutes: 180 };
const monday = new Date("2026-12-21T04:00:00Z");
const before = new Date(monday.getTime() - 1);
const empty = (): Guide => ({ common: [], days: Array.from({ length: 7 }, () => []) });
const row = (guide: Guide, checkedDay: string | null = null) => ({ guide, checkedDay, version: 3 });

test("Пустая подготовка, пробелы, черновик и одни разделители оставляют вход доступным", () => {
  const guide = empty();
  guide.days[1]!.push({ kind: "divider", text: "" }, { kind: "text", text: " " });
  const stored = { ...row(guide), draft: { ...empty(), days: guide.days.map(() => [{ kind: "text", text: "Черновик" }]) } };
  const result = preparationStatus(stored, config, monday);
  assert.equal(result.required, false);
  assert.equal(canConfirm(result, result), false);
});

test("Материалы понедельника появляются строго в 07:00, воскресные правила не смешиваются", () => {
  const guide = empty();
  guide.days[1]!.push({ kind: "note", text: "Понедельник" });
  assert.equal(preparationStatus(row(guide), config, before).required, false);
  assert.equal(preparationStatus(row(guide), config, monday).required, true);
  assert.equal(preparationStatus(row(guide), { ...config, resetHour: 8 }, monday).required, false);
});

test("Подтверждение сохраняется при правке до сброса, следующий день проверяется отдельно", () => {
  const guide = empty();
  guide.days[1]!.push({ kind: "title", text: "Эталоны" });
  guide.days[0]!.push({ kind: "text", text: "Воскресенье" });
  const old = preparationStatus(row(guide), config, before);
  assert.equal(old.required, true);
  assert.equal(old.resetAt, monday.toISOString());
  const checked = { ...row(guide, old.day), version: 4 };
  assert.equal(preparationStatus(checked, config, before).required, false);
  const next = preparationStatus(checked, config, monday);
  assert.equal(next.required, true);
  assert.equal(canConfirm(next, { ...next, day: old.day }), false);
  assert.equal(canConfirm(next, { ...next, version: 3 }), false);
  assert.equal(canConfirm(next, next), true);
});

test("Скриншот без подписи требует просмотра, одинаковое фото хранится один раз", () => {
  const guide = empty();
  const image = "a232736e-3462-4c12-8d01-519fd9462eca";
  guide.days[0]!.push({ kind: "image", image, text: "" });
  guide.days[1]!.push({ kind: "image", image, text: "Комментарий" });
  assert.ok(validGuide(guide));
  assert.deepEqual(imageIds(guide), [image]);
  assert.ok(preparationStatus(row(guide), config, before).required);
});

test("Некорректный документ, чужой URL и неизвестные блоки отклоняются", () => {
  assert.ok(!validGuide(null));
  assert.ok(!validGuide({ common: [], days: [] }));
  for (const b of [null, { kind: "html", text: "" }, { kind: "image", image: "https://example.com", text: "" },
    { kind: "text", text: 1 }, { kind: "divider", text: "\0" }]) {
    assert.ok(!validGuide({ ...empty(), days: empty().days.map(() => [b]) }));
  }
});

test("Онбординг принимает жирный текст с фоном и прежнюю разметку без диапазонов", () => {
  const guide = empty();
  guide.days[1]!.push({ kind: "text", text: "**Эталон**" }, {
    kind: "text", text: "Эталон сделки", spans: [{ from: 0, to: 6, styles: ["bold", "green"] }],
  });
  assert.ok(validGuide(guide));
});

test("Онбординг отклоняет неверные границы, пересечения и неизвестные стили", () => {
  const mark = { from: 0, to: 2, styles: ["bold"] };
  for (const spans of [null, [null], [{ ...mark, from: -1 }], [{ ...mark, to: 4 }],
    [mark, mark], [{ ...mark, styles: ["unknown"] }]]) {
    assert.equal(validGuide({ ...empty(), days: empty().days.map(() => [{ kind: "text", text: "abc", spans }]) }), false);
  }
});

test("После переноса старый клиент не может заново опубликовать общую часть", () => {
  assert.equal(validGuide({ ...empty(), common: [{ kind: "text", text: "Эталон" }] }), false);
});

test("Материалы среды требуют проверки только в среду, фотографии сохраняются в документе", () => {
  const guide = empty();
  const image = "a232736e-3462-4c12-8d01-519fd9462eca";
  guide.days[3]!.push(
    { kind: "title", text: "Среда" },
    { kind: "text", text: "Эталон", spans: [{ from: 0, to: 6, styles: ["bold", "green"] }] },
    { kind: "image", image, text: "Вход" },
  );
  assert.ok(validGuide(guide));
  assert.deepEqual(imageIds(guide), [image]);
  for (let i = 0; i < 7; i++) {
    const date = new Date(monday.getTime() + i * 86400000);
    assert.equal(preparationStatus(row(guide), config, date).required, i === 2);
  }
});
