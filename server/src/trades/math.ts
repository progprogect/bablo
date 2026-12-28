export type TradeSide = "long" | "short";

/** Пресеты соотношения риск/прибыль из docs/PROJECT.md. */
/**
 * СЛОВАРЬ известных пресетов R/R: используется для разбора строки (parseRRRatio), для
 * столбцов сетки статистики (matchRrPreset по достигнутому R) и для ручного оверрайда R
 * в админке. Здесь 1/4 остаётся, даже когда его нельзя выбрать при постановке тейка:
 * достигнутые 4R (ручная цена TP, старые сделки) должны попадать в свой столбец.
 *
 * У старых сделок rrPreset "1/5".."1/10" остаётся в БД как строка — на расчёты не влияет
 * (parseRRRatio для них вернёт null, факт сделки считается по ценам/исполнениям);
 * из инсайтов по пресетам такие сделки просто выпадают.
 */
export const RR_PRESETS = [
  "1/1",
  "1/1.5",
  "1/2",
  "1/3",
  "1/4",
] as const;
export type RRPreset = (typeof RR_PRESETS)[number];

/**
 * Пресеты, доступные ДЛЯ ВЫБОРА при постановке тейка (то, что видно в карточке сделки).
 * Список последовательно сокращался: 1/10 (до 21.08.2026) → 1/6 (30.08.2026) →
 * 1/4 (31.08.2026) → 1/3 (09.09.2026) — дальние цели не использовались.
 * Отдельно от RR_PRESETS: убрать пресет из выбора нельзя ценой потери столбца
 * статистики и админского оверрайда (см. комментарий к RR_PRESETS).
 */
export const TP_SELECTABLE_PRESETS = ["1/0.9", "1/1", "1/1.5", "1/1.9", "1/2", "1/3"] as const;

/** Можно ли выбрать этот пресет при постановке тейка (см. TP_SELECTABLE_PRESETS). */
export function isSelectableTpPreset(preset: string): boolean {
  return (TP_SELECTABLE_PRESETS as readonly string[]).includes(preset);
}

/**
 * Знает ли движок такой пресет: сетка статистики плюс то, что можно выбрать кнопкой.
 * Списки разные (в сетке живёт 1/4, которого нет в выборе; в выборе — 1/0.9 и 1/1.9,
 * которых нет в сетке), и разбор строки должен знать объединение.
 *
 * Функция, а не константа-объединение: PARTIAL_TP_SELECTABLE_PRESETS объявлен ниже по
 * файлу, и константа читала бы его до инициализации.
 */
function isKnownPreset(preset: string): boolean {
  return (
    (RR_PRESETS as readonly string[]).includes(preset) ||
    (TP_SELECTABLE_PRESETS as readonly string[]).includes(preset) ||
    (PARTIAL_TP_SELECTABLE_PRESETS as readonly string[]).includes(preset)
  );
}

/**
 * "1/2" → 2 (прибыль вдвое больше риска); неизвестный пресет (старые "1/5".."1/10") — null.
 *
 * До 04.12.2026 словарём были только RR_PRESETS, и выбираемые 1/0.9 и 1/1.9 в него не
 * входили: кнопки в карточке были (с 22.11.2026), но сохранить такой тейк было нельзя —
 * сервер отвечал «Некорректный пресет соотношения риск/прибыль», потому что цена цели
 * считается как раз отсюда. Это и была жалоба «нет выбора 1.9R».
 */
export function parseRRRatio(preset: string): number | null {
  if (!isKnownPreset(preset)) return null;
  const match = /^1\/(\d+(\.\d+)?)$/.exec(preset);
  if (!match?.[1]) return null;
  return Number(match[1]);
}

/** Сумма риска сделки в USDT: |вход − стоп| × количество монет. */
export function computeRiskUsd(entryPrice: number, slPrice: number, quantity: number): number {
  return Math.abs(entryPrice - slPrice) * quantity;
}

/** Цена тейк-профита от соотношения риск/прибыль и фактической цены входа. */
export function computeTakeProfitPrice(
  entryPrice: number,
  slPrice: number,
  side: TradeSide,
  ratio: number,
): number {
  const riskDistance = Math.abs(entryPrice - slPrice);
  const rewardDistance = riskDistance * ratio;
  return side === "long" ? entryPrice + rewardDistance : entryPrice - rewardDistance;
}

/** При смене цели подтянутый SL не меняет единицу R. Старые сделки могут быть без riskUsd. */
export function computeReplacementTp(
  entry: number, sl: number, side: TradeSide, ratio: number, riskUsd: number, quantity: number,
): number {
  if (!(riskUsd > 0 && quantity > 0)) return computeTakeProfitPrice(entry, sl, side, ratio);
  const distance = (riskUsd / quantity) * ratio;
  return side === "long" ? entry + distance : entry - distance;
}

/** SL для лонга должен быть ниже входа, для шорта — выше. */
export function isValidStopLoss(entryPrice: number, slPrice: number, side: TradeSide): boolean {
  return side === "long" ? slPrice < entryPrice : slPrice > entryPrice;
}

/** TP для лонга должен быть выше входа, для шорта — ниже. */
export function isValidTakeProfit(entryPrice: number, tpPrice: number, side: TradeSide): boolean {
  return side === "long" ? tpPrice > entryPrice : tpPrice < entryPrice;
}

/** Фиксированная доля объёма, закрываемая на уровне частичной фиксации (см. docs/PROJECT.md). */
export const PARTIAL_TP_PERCENT = 70;

/**
 * Начиная с этого R/R частичная фиксация обязательна — дальние тейки без промежуточной
 * фиксации слишком легко «отдают» уже взятую прибыль. С 31.08.2026 пресетов 1/5+ в выборе
 * нет, но правило остаётся страховкой для тейка, заданного ВРУЧНУЮ ценой.
 */
export const PARTIAL_TP_REQUIRED_MIN_RATIO = 5;

/**
 * Потолок R/R для уровня частичной фиксации: не дальше 1/3 от входа.
 * Дальше — уже зона основного тейка; промежуточная фиксация должна быть ближе.
 */
export const PARTIAL_TP_MAX_RATIO = 3;

/**
 * Пресеты частичной фиксации для СТАТИСТИКИ: к ним matchPartialPreset приводит
 * фактический R/R частичной фиксации (history/monthlyStats.ts). Это сетка столбцов, а не
 * список кнопок, — ровно как RR_PRESETS против TP_SELECTABLE_PRESETS.
 */
export const PARTIAL_TP_PRESETS = ["1/1", "1/2", "1/3"] as const;

/**
 * Пресеты, доступные ДЛЯ ВЫБОРА на уровне частичной фиксации (кнопки в карточке сделки).
 * 1/1.9 добавлен 04.12.2026 по просьбе пользователя — тем же шагом, что и у основного
 * тейка, где 1/1.9 есть с 22.11.2026.
 *
 * На сервер уходит ЦЕНА частичной фиксации, а не пресет (см. PATCH /api/trades/:id/tp),
 * поэтому список нужен клиенту; здесь он лежит как источник правды для синхронизации и
 * как место, где видно: выбор и сетка статистики — разные вещи. Фиксация на 1.9R попадёт
 * в столбец 1/2, как и основной тейк 1/1.9.
 */
export const PARTIAL_TP_SELECTABLE_PRESETS = ["1/1", "1/1.9", "1/2", "1/3"] as const;

/** Нужна ли частичная фиксация при данном соотношении риск/прибыль основного TP. */
export function requiresPartialTakeProfit(ratio: number): boolean {
  return Number.isFinite(ratio) && ratio >= PARTIAL_TP_REQUIRED_MIN_RATIO;
}

/**
 * «Выравнивающие» пресеты TP — для входа с проскальзыванием (решение от 21.08.2026).
 * Кейс: вход проскользнул, и желаемый ценовой уровень тейка стал ближе стопа — сделка
 * 1/1 превратилась бы в «прибыль меньше убытка». Вместо переноса тейка ДАЛЬШЕ (за
 * торговый уровень) сужаем стоп: выбор «1/0.9» ставит TP на 0.9×R₀ и переносит SL на
 * −0.9×R₀ (R₀ — исходная дистанция стопа) → соотношение 1/1; «1/1.9» — TP на 1.9×R₀,
 * SL так же на −0.9×R₀ → соотношение ≈1/2.1. Риск сделки при этом ужимается до 0.9
 * планового — осознанный компромисс вместо раздутого проскальзыванием убытка.
 *
 * Намеренно НЕ в RR_PRESETS: это не «столбцы статистики», а операция выравнивания;
 * в сетке месяца такие сделки лягут по фактически достигнутому R (1R / 2R).
 */
/** Фактическое R/R по ценам входа, SL и целевого уровня (null, если риск нулевой). */
export function computeRiskRewardRatio(entryPrice: number, slPrice: number, targetPrice: number): number | null {
  const risk = Math.abs(entryPrice - slPrice);
  if (!(risk > 0)) return null;
  return Math.abs(targetPrice - entryPrice) / risk;
}

/**
 * Цена частичной фиксации должна лежать строго между входом и основным TP — так частичный
 * ордер срабатывает раньше основного по мере движения цены в прибыль, а не после него.
 */
export function isValidPartialTakeProfit(
  entryPrice: number,
  tpPrice: number,
  partialTpPrice: number,
  side: TradeSide,
): boolean {
  return side === "long"
    ? partialTpPrice > entryPrice && partialTpPrice < tpPrice
    : partialTpPrice < entryPrice && partialTpPrice > tpPrice;
}

/**
 * Частичная фиксация не должна быть дальше 1/3 R от входа (PARTIAL_TP_MAX_RATIO) —
 * даже если основной TP ещё дальше и «между входом и TP» формально выполняется.
 */
export function isPartialTakeProfitWithinMaxRatio(
  entryPrice: number,
  slPrice: number,
  partialTpPrice: number,
): boolean {
  const ratio = computeRiskRewardRatio(entryPrice, slPrice, partialTpPrice);
  return ratio !== null && ratio <= PARTIAL_TP_MAX_RATIO;
}

/**
 * Допуск при сравнении фактического R/R partial с целевым пресетом.
 * 0.2 отделяет 1/3 (3) от 1/2 (2) и 1/1 (1) с запасом на округление цены.
 */
export const PARTIAL_RATIO_MATCH_EPSILON = 0.2;

/**
 * Правила подтягивания SL после partial: ход остатка от уровня фиксации до нового
 * стопа — не больше 2R.
 * - partial ≈ 1/3 → SL на 1/1 (3R − 1R = 2R хода)
 * - partial ≈ 1/2 → SL на вход / 0R (2R − 0R = 2R хода)
 * Partial на 1/1 правило не включает (ход до входа был бы только 1R — другая логика).
 */
export const SL_AFTER_PARTIAL_RULES = [
  { partialRatio: 3, slRatio: 1 },
  { partialRatio: 2, slRatio: 0 },
] as const;

/** @deprecated Используйте SL_AFTER_PARTIAL_RULES; оставлено для совместимости импортов. */
export const PARTIAL_TP_TRIGGER_MOVE_SL_RATIO = 3;
/** @deprecated Новый стоп после partial на 1/3; для 1/2 — 0 (вход). */
export const SL_AFTER_PARTIAL_RATIO = 1;

/** Partial-цена близка к заданному R/R. */
export function isPartialTakeProfitNearRatio(
  entryPrice: number,
  slPrice: number,
  partialTpPrice: number,
  targetRatio: number,
  epsilon: number = PARTIAL_RATIO_MATCH_EPSILON,
): boolean {
  const ratio = computeRiskRewardRatio(entryPrice, slPrice, partialTpPrice);
  if (ratio === null) return false;
  return Math.abs(ratio - targetRatio) <= epsilon;
}

/**
 * SL уже на стороне прибыли относительно входа (безубыток или лучше) —
 * стоп не исходный защитный (−1R).
 */
export function isStopOnProfitSide(entryPrice: number, slPrice: number, side: TradeSide): boolean {
  return side === "long" ? slPrice >= entryPrice : slPrice <= entryPrice;
}

/** Текущий SL уже не хуже целевого (для лонга ≥ target, для шорта ≤ target). */
export function isSlAtOrBeyondTarget(
  slPrice: number,
  targetSlPrice: number,
  side: TradeSide,
): boolean {
  return side === "long" ? slPrice >= targetSlPrice : slPrice <= targetSlPrice;
}

/** Остаток объёма после partial (неотрицательный). */
export function computeRemainderQuantity(totalQuantity: number, partialQuantity: number): number {
  if (!(totalQuantity > 0)) return 0;
  const remainder = totalQuantity - Math.max(0, partialQuantity);
  return remainder > 0 ? remainder : 0;
}

/**
 * Цена нового SL после partial по правилу 2R-хода.
 * slRatio 0 → вход; иначе computeTakeProfitPrice с этим R/R (исходный SL = −1R).
 */
export function computeSlPriceAfterPartial(
  entryPrice: number,
  originalSlPrice: number,
  side: TradeSide,
  slRatio: number,
): number {
  if (slRatio <= 0) return entryPrice;
  return computeTakeProfitPrice(entryPrice, originalSlPrice, side, slRatio);
}

/**
 * Решение: нужно ли после исполненной partial подтянуть SL (ход остатка ≤ 2R).
 * Чистая функция без I/O — покрывается тестами; I/O живёт в trades/service.
 */
export type MoveSlAfterPartialDecision =
  | { action: "skip"; reason: string }
  | {
      action: "move";
      newSlPrice: number;
      remainderQuantity: number;
      partialRatio: number;
      slRatio: number;
    };

export function decideMoveSlAfterPartial(input: {
  side: TradeSide;
  entryPrice: number;
  slPrice: number;
  partialTpPrice: number | null;
  partialTpFilledAt: Date | string | null;
  quantity: number;
  partialTpQuantity: number | null;
}): MoveSlAfterPartialDecision {
  if (!input.partialTpFilledAt) {
    return { action: "skip", reason: "частичная фиксация ещё не исполнена" };
  }
  if (input.partialTpPrice === null || !(input.partialTpPrice > 0)) {
    return { action: "skip", reason: "нет цены частичной фиксации" };
  }
  if (!(input.entryPrice > 0) || !(input.slPrice > 0)) {
    return { action: "skip", reason: "нет валидных entry/SL" };
  }
  // После подтягивания SL на вход (1/2) или +1R (1/3) риск от текущего стопа
  // уже не исходный −1R — ratio partial считать нельзя. Идемпотентный выход.
  if (isStopOnProfitSide(input.entryPrice, input.slPrice, input.side)) {
    return { action: "skip", reason: "SL уже на стороне прибыли (уже подтянут)" };
  }

  const matchedRule = SL_AFTER_PARTIAL_RULES.find((rule) =>
    isPartialTakeProfitNearRatio(
      input.entryPrice,
      input.slPrice,
      input.partialTpPrice!,
      rule.partialRatio,
    ),
  );
  if (!matchedRule) {
    return {
      action: "skip",
      reason: "частичная фиксация не на R/R ≈ 1/2 или 1/3 — SL не двигаем",
    };
  }

  const newSlPrice = computeSlPriceAfterPartial(
    input.entryPrice,
    input.slPrice,
    input.side,
    matchedRule.slRatio,
  );

  if (isSlAtOrBeyondTarget(input.slPrice, newSlPrice, input.side)) {
    return { action: "skip", reason: "SL уже на целевом уровне или лучше (уже подтянут)" };
  }

  const partialQty = input.partialTpQuantity ?? 0;
  const remainderQuantity = computeRemainderQuantity(input.quantity, partialQty);
  if (!(remainderQuantity > 0)) {
    return { action: "skip", reason: "нет остатка объёма для нового SL" };
  }

  return {
    action: "move",
    newSlPrice,
    remainderQuantity,
    partialRatio: matchedRule.partialRatio,
    slRatio: matchedRule.slRatio,
  };
}

/** @deprecated Алиас decideMoveSlAfterPartial — раньше правило было только для 1/3. */
export function decideMoveSlAfterPartialOneToThree(
  input: Parameters<typeof decideMoveSlAfterPartial>[0],
): MoveSlAfterPartialDecision {
  return decideMoveSlAfterPartial(input);
}

/**
 * Кол-во монет для частичного закрытия — та же точность (кол-во знаков после запятой),
 * что и у объёма всей позиции, иначе биржа отклонит ордер за несоответствие lot size.
 * Остаток (для основного TP) считается вычитанием, а не отдельным round — так сумма
 * partial + remainder всегда точно равна исходному объёму.
 */
export function computePartialTpQuantity(quantity: number, quantityDecimals: number): number {
  const raw = (quantity * PARTIAL_TP_PERCENT) / 100;
  const factor = 10 ** quantityDecimals;
  return Math.floor(raw * factor) / factor;
}

/** Кол-во знаков после запятой у строкового представления количества монет. */
export function decimalsOf(value: string): number {
  const dotIndex = value.indexOf(".");
  return dotIndex === -1 ? 0 : value.length - dotIndex - 1;
}

/**
 * Результат сделки в R и % по цене закрытия — используется, когда точный реализованный
 * PnL с биржи недоступен (ручное закрытие, резервный путь сверки без ORDER_TRADE_UPDATE).
 * Общая формула для trades/service.ts и realtime/reconcile.ts — раньше дублировалась.
 */
export function computeResultFromPrices(
  side: TradeSide,
  entryPrice: number,
  closePrice: number,
  quantity: number,
  riskUsd: number,
): { resultR: number; resultPct: number } {
  const priceDelta = side === "long" ? closePrice - entryPrice : entryPrice - closePrice;
  const resultR = riskUsd > 0 ? (priceDelta * quantity) / riskUsd : 0;
  const resultPct = entryPrice > 0 ? (priceDelta / entryPrice) * 100 : 0;
  return { resultR, resultPct };
}
