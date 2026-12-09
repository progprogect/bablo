/**
 * Сравнение id ордеров BingX, устойчивое к значениям, сохранённым до 09.12.2026.
 *
 * До этой даты ответы биржи разбирались обычным JSON.parse, и 19-значные id теряли
 * младшие разряды (см. bingx/json.ts). Такие «округлённые» числа лежат в
 * `trades.bingx_order_ids` у старых сделок — и у сделки, открытой в момент выката. Новые
 * id приходят точными строками, и простое String(a) === String(b) перестало бы находить
 * старые: детекция закрытия по WS у открытой сделки молча сломалась бы.
 *
 * Правило: две строки сравниваются точно. Если хотя бы одна сторона — число (значит,
 * старое, уже искажённое), сравниваем так, как сравнивали всегда, — по double: оно
 * искажает точную строку ровно в то же число.
 */
export function sameOrderId(a: unknown, b: unknown): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  if (typeof a !== "number" && typeof a !== "string") return false;
  if (typeof b !== "number" && typeof b !== "string") return false;
  if (String(a) === String(b)) return true;
  if (typeof a === "number" || typeof b === "number") {
    const left = Number(a);
    const right = Number(b);
    return Number.isFinite(left) && left === right;
  }
  return false;
}

/**
 * Ключи для поиска id в множестве (Set/Map), согласованные с sameOrderId: сама строка и
 * её «округлённая» форма, в которой id лежали до 09.12.2026. Множество известных id
 * заполняется ключами каждого значения, а ищется — по ключам искомого: так точный id из
 * свежего ответа биржи находит свою старую, округлённую запись.
 */
export function orderIdLookupKeys(id: unknown): string[] {
  if (typeof id !== "number" && typeof id !== "string") return [];
  const exact = String(id);
  const rounded = Number(exact);
  if (!Number.isFinite(rounded)) return [exact];
  const legacy = String(rounded);
  return legacy === exact ? [exact] : [exact, legacy];
}
