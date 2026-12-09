/**
 * Разбор JSON от BingX без потери точности в идентификаторах.
 *
 * id ордеров и позиций у BingX — 19-значные целые (например 2077751560515465193). Обычный
 * JSON.parse превращает их в double, а double хранит точно только 15–16 значащих цифр:
 * id молча становится «круглым» соседом (2077751560515465200). Сравнения при этом
 * работали — обе стороны искажались одинаково, — но любой запрос к бирже ПО id (отмена
 * ордера, статус ордера) уходил с чужим номером и получал «order not exist». Найдено
 * 09.12.2026: кнопка «поменять тейк на 2R» не могла снять старый тейк.
 *
 * Здесь такие целые превращаются в строки ДО разбора. Трогаются только «голые» целые из
 * 16+ цифр вне строковых литералов: цены и объёмы идут с точкой, метки времени — 13 цифр,
 * а 16+ цифр без точки и так не представимы точно, так что строка ничего не теряет.
 */

/** С какой длины целое уже нельзя хранить в double без потерь (2^53 — 16 цифр). */
const MIN_UNSAFE_DIGITS = 16;

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

/** Текст JSON, в котором большие целые вне строк заключены в кавычки. */
export function quoteLargeIntegers(raw: string): string {
  let out = "";
  let index = 0;
  let inString = false;

  while (index < raw.length) {
    const char = raw[index]!;

    if (inString) {
      out += char;
      if (char === "\\") {
        // Экранированный символ переносим как есть — в том числе \" внутри строки.
        out += raw[index + 1] ?? "";
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }

    if (char === '"') {
      inString = true;
      out += char;
      index += 1;
      continue;
    }

    const startsNumber = isDigit(char) || (char === "-" && isDigit(raw[index + 1]));
    if (!startsNumber) {
      out += char;
      index += 1;
      continue;
    }

    // Число целиком: знак, цифры, дробная часть и экспонента — как в грамматике JSON.
    let end = index + 1;
    while (end < raw.length && /[0-9.eE+-]/.test(raw[end]!)) end += 1;
    const token = raw.slice(index, end);
    const digits = token.startsWith("-") ? token.slice(1) : token;
    const isPlainInteger = /^\d+$/.test(digits);
    out += isPlainInteger && digits.length >= MIN_UNSAFE_DIGITS ? `"${token}"` : token;
    index = end;
  }

  return out;
}

/** JSON.parse, после которого большие целые (id ордеров BingX) — точные строки. */
export function parseBingxJson<T>(raw: string): T {
  return JSON.parse(quoteLargeIntegers(raw)) as T;
}
