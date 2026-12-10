import type { TradeOutcome } from "../history/outcome.js";
import { getLocalHour, getNextResetAt } from "./tradingDay.js";

export type BlockType =
  | "cooldown"
  /**
   * Ручная блокировка торговли (risk/manualBlocks.ts): закрытый час суток или
   * запланированное окно. Единственный тип, который НЕ хранится в risk_locks: часы
   * повторяются каждый день, окна заданы наперёд — лок выводится из состояния
   * manual_trading_blocks + текущего времени на лету (risk/manualBlocksService.ts).
   */
  | "manual_block"
  /**
   * Выходной день недели (правило #19): по пятницам торговля закрыта целиком. Как и
   * manual_block, в risk_locks не хранится — выводится из кода и ключа торгового дня.
   */
  | "weekday_day_off"
  /**
   * Добровольная пауза «поберечь депозит» — единственный лок, который пользователь ставит
   * себе сам кнопкой на дашборде (раньше — ответом на поп-ап про состояние, убран
   * 20.09.2026). Хранится в risk_locks и НЕ входит в MANAGED_TYPES, чтобы пересборка
   * дневных локов его не стирала.
   */
  | "voluntary_pause"
  /**
   * «Валерьянка» и «Гулять» (правило #25, 10.12.2026) — круглые кнопки на главном экране:
   * пользователь сам закрывает себе торговлю на день (Валерьянка с 17:00 — и на завтра).
   * Как и пауза #13, хранятся в risk_locks и НЕ входят в MANAGED_TYPES.
   */
  | "valerian"
  | "walk"
  | "daily_loss"
  | "daily_stop_losses"
  /**
   * Лимит тейков дня исчерпан. С 25.10.2026 бывает только в ПН и ПТ (правило #16):
   * в обычные дни тейки день не закрывают вовсе.
   */
  | "daily_take_profits"
  /** За день есть и тейк, и стоп — смешанный день закрыт (правило #15). */
  | "daily_mixed_outcomes"
  /** Первая сделка дня закрыта тейком ≥ 2R — день закрыт (правило #22). */
  | "first_strong_tp"
  /** В день «одного результата» первая сделка закрыта не по плану — день закрыт (правило #24). */
  | "weekday_off_plan_close"
  /** Первая сделка воскресенья закрыта стопом — день закрыт (правило #23). */
  | "first_stop_closes_day"
  /** Пять тейков подряд — день закрыт и следующий выходной (правило #20, risk/streakDaysOff.ts). */
  | "take_streak"
  /** Крайняя сделка вчера и первая сегодня — обе по стопу: день закрыт и следующий выходной (правило #21). */
  | "edge_stops"
  | "asset_sl_today";

/** Глобальные блокировки — скрывают форму открытия целиком. */
export type GlobalBlockType = Exclude<BlockType, "asset_sl_today">;

export type Block = {
  type: BlockType;
  /**
   * Причина для плашки на дашборде. Коротко — две строки на iPhone максимум: под причиной
   * идёт крупный таймер, поэтому «торговля возобновится после сброса дня» дописывать не
   * надо, на этот вопрос отвечает он (правка 02.10.2026 по просьбе пользователя).
   */
  reason: string;
  until: Date;
  /** Только для asset_sl_today — символ, по которому сегодня уже был стоп. */
  symbol?: string;
};

export function isGlobalBlock(block: { type: string }): boolean {
  return block.type !== "asset_sl_today";
}

/** Короткое имя актива для UI: TIA-USDT → TIA. */
export function displaySymbol(symbol: string): string {
  return symbol.replace(/-USDT$/, "");
}

export type RiskLimitsConfig = {
  cooldownMinutes: number;
  /** Отрицательное число, например -2. */
  dailyLossLimitR: number;
  /** Положительное число, например 3. */
  dailyProfitLimitR: number;
  resetHour: number;
  tzOffsetMinutes: number;
};

export type DailyLimitCounters = {
  sumR: number;
  slCount: number;
  tpCount: number;
};

/**
 * Сколько сделок за день, закрытых по стопу, блокируют торговлю до следующего дня —
 * независимо от суммы R и от того, шли эти сделки подряд или нет.
 */
export const DAILY_STOP_LOSS_LIMIT = 2;

/**
 * День недели с ужесточённым дневным лимитом. `takeClosesDay` — закрывает ли день ещё и
 * первый тейк: в ПН, ВТ и ПТ закрывает (правило #16), в СБ нет — там день закрывает
 * только стоп (правило #17).
 */
export type WeekdayLimitRule = {
  /** «Сегодня суббота» — уведомление на главной (risk/dayNotices.ts). */
  nominative: string;
  /**
   * «Стоп в субботу» — текст блокировки. Предлог хранится вместе с днём: вторнику нужно
   * «во вторник», и выбирать предлог по первой букве в шаблоне было бы правилом русской
   * фонетики в риск-движке.
   */
  inDay: string;
  takeClosesDay: boolean;
};

/**
 * Дни недели, в которые дневной лимит жёстче обычного. Ключ — номер дня как у
 * Date#getUTCDay (1 — ПН, 2 — ВТ, 5 — ПТ, 6 — СБ).
 *
 * - **ПН, ВТ и ПТ** (правило #16, 10.10.2026, тейк добавлен 25.10.2026): день закрывает
 *   ОДНА закрытая сделка, всё равно с каким исходом. Начало недели — худшее время
 *   настаивать: рынок ещё не показал характер недели, а в пятницу решения портит фиксация
 *   позиций перед выходными. Поэтому и прибыль здесь забирают сразу. Вторник переехал
 *   сюда 07.12.2026 по просьбе пользователя («ВТ — один тейк первой сделкой и стоп
 *   торговля, как в понедельник»); с 03.12.2026 он жил в группе ниже, с одним стопом.
 * - **СБ** (правило #17, запрос пользователя от 06.11.2026): день закрывает один стоп, а
 *   тейки — не закрывают. Второй заход после стопа чаще всего попытка отыграться;
 *   удачный же день обрывать незачем.
 *
 * Один словарь, а не список отдельно от подписей: добавить день = добавить строку,
 * рассинхрону взяться негде.
 */
const WEEKDAY_LIMITS: Record<number, WeekdayLimitRule> = {
  1: { nominative: "понедельник", inDay: "в понедельник", takeClosesDay: true },
  2: { nominative: "вторник", inDay: "во вторник", takeClosesDay: true },
  6: { nominative: "суббота", inDay: "в субботу", takeClosesDay: false },
};

/** Сколько стопов — и там, где тейк тоже закрывает день, тейков — закрывают такой день. */
export const WEEKDAY_SINGLE_LIMIT = 1;

/**
 * Выходные дни недели (правило #19): торговый день закрыт целиком — ни одного входа,
 * независимо от часа, исходов и серий.
 *
 * - **Пятница** (запрос пользователя от 06.11.2026): на краях недели сделки и так
 *   давались тяжелее всего, и вместо «одного результата» (#16) пятница стала выходным.
 * - **Вторник** (запрос пользователя от 07.12.2026): днём раньше он стал закрываться
 *   первым же результатом, как понедельник, а теперь закрыт целиком.
 *
 * `sinceDay` — торговый день, с которого выходной действует, `untilDay` — первый день,
 * когда он УЖЕ НЕ действует. Обе даты нужны не блокировкам (их считают для сегодня), а
 * КАЛЕНДАРЮ: тот красит прошлые дни, и без них все вторники истории стали бы серыми
 * задним числом, а пятницы 06.11–04.12.2026 перестали бы быть серыми, хотя выходными
 * они были. Поэтому даты здесь, рядом с самим правилом, а не в календаре.
 *
 * Пятница вернулась в торговлю 07.12.2026 по просьбе пользователя: вместо выходного в ней
 * теперь действует правило #23 — день закрывает стоп ПЕРВОЙ сделкой
 * (FIRST_STOP_CLOSES_DAY). Запись о выходном осталась с `untilDay`, чтобы прошлые
 * выходные пятницы не пропали из календаря.
 *
 * День берётся торговый, а не календарный: вторничный день длится с 07:00 вторника до
 * 07:00 среды, как и все остальные дни риск-плана.
 *
 * Правило #16 (один результат в ПН, ВТ и ПТ) для пятницы и вторника при этом остаётся в
 * коде, но недостижимо: открыть сделку в эти дни нельзя вовсе. Если выходной когда-нибудь
 * снимут, оно заработает само.
 */
const DAY_OFF_WEEKDAYS: Record<number, { name: string; sinceDay: string; untilDay?: string }> = {
  2: { name: "Вторник", sinceDay: "2026-12-08" },
  5: { name: "Пятница", sinceDay: "2026-11-06", untilDay: "2026-12-07" },
};

/** Название выходного дня («Вторник») или null, если этот день рабочий. */
export function dayOffWeekdayName(dayKey: string): string | null {
  const weekday = weekdayOfDayKey(dayKey);
  if (weekday === null) return null;
  const dayOff = DAY_OFF_WEEKDAYS[weekday];
  if (!dayOff) return null;
  // Ключи дня — ISO (YYYY-MM-DD), поэтому сравнение строк корректно.
  if (dayKey < dayOff.sinceDay) return null;
  if (dayOff.untilDay !== undefined && dayKey >= dayOff.untilDay) return null;
  return dayOff.name;
}

/**
 * Блокировка «сегодня выходной» до сброса дня, или null — день рабочий. Не зависит ни от
 * сделок, ни от счётчиков, поэтому считается на лету рядом с ручными блокировками, а не
 * через пересборку risk_locks.
 */
export function buildDayOffBlock(
  now: Date,
  dayKey: string,
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
): Block | null {
  const name = dayOffWeekdayName(dayKey);
  if (name === null) return null;
  return {
    type: "weekday_day_off",
    // Тон подбадривающий намеренно (просьба пользователя от 06.11.2026): выходной — это
    // не наказание и не сорванный день, а возможность отдохнуть, и плашка не должна
    // читаться как запрет. Без названия дня недели в хвосте: день может быть любой.
    reason: `${name} — выходной. Сегодня можно отдохнуть`,
    until: getNextResetAt(now, config.resetHour, config.tzOffsetMinutes),
  };
}


/**
 * День недели ТОРГОВОГО дня по его ключу (YYYY-MM-DD, см. risk/tradingDay.ts): 0 — вс,
 * 1 — пн … 6 — сб. Ключ уже в локальной таймзоне и сдвинут на час сброса, поэтому сделка,
 * закрытая в ночь с пятницы на субботу до 07:00, относится к пятнице — как и должна.
 */
export function weekdayOfDayKey(dayKey: string): number | null {
  const ms = Date.parse(`${dayKey}T00:00:00Z`);
  return Number.isFinite(ms) ? new Date(ms).getUTCDay() : null;
}

/** Правило дня недели для этого торгового дня; null — обычный день. */
export function weekdayLimitRule(dayKey: string): WeekdayLimitRule | null {
  const weekday = weekdayOfDayKey(dayKey);
  return weekday !== null ? (WEEKDAY_LIMITS[weekday] ?? null) : null;
}

/**
 * День с предлогом для текста блокировки («в субботу», «во вторник»); null — в этот день
 * дневной лимит стопов обычный. Непустое во все дни правил #16 и #17: один стоп закрывает
 * день и там, и там, различается только судьба тейков.
 */
export function singleStopWeekdayLabel(dayKey: string): string | null {
  return weekdayLimitRule(dayKey)?.inDay ?? null;
}

/** Лимит стопов дня с учётом дня недели: в ПН, ВТ, ПТ и СБ хватает одного (правила #16, #17). */
export function dayStopLimitForDayKey(dayKey: string): number {
  return weekdayLimitRule(dayKey) !== null ? WEEKDAY_SINGLE_LIMIT : DAILY_STOP_LOSS_LIMIT;
}

/**
 * Лимит тейков дня: `null` — тейки день не закрывают. Так теперь в обычные дни
 * (просьба пользователя от 25.10.2026): пока идут тейки, торговать можно сколько
 * хочется — день заканчивает стоп, а не прибыль. Вместе с этим ушли правило #5
 * (два тейка за день), правило #6 (тейк ≥ 2R) и правило #3 (+3R за день).
 *
 * В ПН, ВТ и ПТ остаётся 1 (правило #16): в начале недели и перед выходными прибыль
 * забирают сразу. В СБ (правило #17) тейки день НЕ закрывают — там жёстче только лимит
 * стопов.
 */
export function dayTakeLimitForDayKey(dayKey: string): number | null {
  return weekdayLimitRule(dayKey)?.takeClosesDay === true ? WEEKDAY_SINGLE_LIMIT : null;
}

/**
 * «Полный» тейк — 2R и выше (пресет 1:2+). До 25.10.2026 такой тейк сам закрывал день
 * (правило #6); теперь прибыль день не закрывает, и признак остался только историей в
 * `daily_stats.strong_take_profit` — на блокировки он больше не влияет.
 */
export const STRONG_TP_MIN_R = 2;

/**
 * Допуск при сравнении с порогом: комиссии BingX и слиппаж fill съедают 0.05–0.15R, и
 * фактические 1.85R — это всё тот же тейк 1:2.
 */
const STRONG_TP_TOLERANCE = 0.2;

/** Тейк считается «полным» (1:2+), если resultR почти достиг STRONG_TP_MIN_R. */
export function isStrongTakeProfit(resultR: number): boolean {
  return resultR >= STRONG_TP_MIN_R - STRONG_TP_TOLERANCE;
}

/**
 * Правило #24 (запрос пользователя от 07.12.2026): в дни «одного результата» (ПН и ВТ,
 * правило #16) первая закрытая сделка закрывает день, даже если она закрыта НЕ ПО ПЛАНУ —
 * вручную в приложении, кнопкой или на бирже, мимо своих SL/TP. «Как если бы эта сделка
 * была закрыта по плану»: в такой день решает сам факт сделки, а не её исход.
 *
 * Тейк и стоп сюда не попадают — их закрывают дневные лимиты (`daily_take_profits` и
 * `daily_stop_losses`), и дублировать блокировку незачем. Признак берётся по closeReason
 * (см. `firstTradeOfDay` в risk/service.ts), а не по исходу: стоп, доехавший до
 * безубытка, закрыт планом, хотя его исход и не «sl», — такой день правило не закрывает.
 */
export function evaluateWeekdayOffPlanCloseBlock(
  now: Date,
  /** Первая закрытая сделка текущего торгового дня; null — сделок сегодня ещё нет. */
  firstTrade: { outcome: TradeOutcome; offPlan: boolean } | null,
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
  /** Ключ текущего торгового дня — от него считается правило дня недели. */
  dayKey: string,
): Block | null {
  if (weekdayLimitRule(dayKey)?.takeClosesDay !== true) return null;
  if (firstTrade === null || !firstTrade.offPlan) return null;
  if (firstTrade.outcome === "tp" || firstTrade.outcome === "sl") return null;
  return {
    type: "weekday_off_plan_close",
    reason: "Сделка закрыта не по плану — на сегодня всё",
    until: getNextResetAt(now, config.resetHour, config.tzOffsetMinutes),
  };
}

/**
 * Дни, в которые правило #22 не действует: только четверг. Исключение появилось
 * 05.12.2026 для четверга и субботы («в ЧТВ и в СБ доступно открыть ещё одну сделку,
 * даже если первая сделка в этот день была закрыта по тейку 2R»); 09.12.2026 суббота
 * вернулась под правило по просьбе пользователя — «в субботу если первая сделка закрыта
 * по тейку 2R стоп торговля на день». Четверг остаётся: он и так защищён от выходных за
 * серию (risk/streakDaysOff.ts) как день с лучшей статистикой тейков.
 *
 * Номера дней — как у Date#getUTCDay: 4 — чт.
 */
const FIRST_STRONG_TP_FREE_WEEKDAYS = new Set([4]);

/**
 * Правило #22 (запрос пользователя от 18.11.2026): ПЕРВАЯ сделка дня закрыта тейком
 * ≥ 2R — торговля закрыта до следующего дня. Это возвращение отменённого правила #6
 * («тейк ≥ 2R закрывает день», жило до 25.10.2026) в узкой форме: решает только первая
 * сделка — полный тейк второй или третьей сделкой день не закрывает. Порог тот же, что
 * был у #6 и остался в статистике: isStrongTakeProfit, 2R с допуском на комиссии.
 * Смысл: начать день с полного тейка — лучший его финал, дальше можно не доказывать.
 *
 * С 05.12.2026 правило не действует в ЧТ (см. FIRST_STRONG_TP_FREE_WEEKDAYS; суббота была
 * исключением 05.12–08.12.2026): в четверг после полного тейка можно открыть ещё одну
 * сделку, остальные дневные правила в нём работают как обычно. В субботу день теперь
 * закрывает и полный тейк первой сделкой (#22), и любой стоп (#17).
 */
export function evaluateFirstTradeStrongTpBlock(
  now: Date,
  /** Первая закрытая сделка текущего торгового дня; null — сделок сегодня ещё нет. */
  firstTrade: { outcome: TradeOutcome; resultR: number } | null,
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
  /** Ключ текущего торгового дня — от него считается день недели исключения. */
  dayKey: string,
): Block | null {
  if (firstTrade === null) return null;
  const weekday = weekdayOfDayKey(dayKey);
  if (weekday !== null && FIRST_STRONG_TP_FREE_WEEKDAYS.has(weekday)) return null;
  if (firstTrade.outcome !== "tp" || !isStrongTakeProfit(firstTrade.resultR)) return null;
  return {
    type: "first_strong_tp",
    reason: "Тейк 2R первой сделкой — на сегодня достаточно",
    until: getNextResetAt(now, config.resetHour, config.tzOffsetMinutes),
  };
}

/**
 * Дни, в которые ПЕРВАЯ сделка, закрытая стопом, закрывает торговлю до следующего дня
 * (правило #23). Ключ — день недели как у Date#getUTCDay, `inDay` — подпись с предлогом
 * для текста плашки, `sinceDay` — торговый день, с которого правило действует.
 *
 * - **Воскресенье** (запрос пользователя от 22.11.2026). Отсечка 23.11.2026: выкат
 *   пришёлся на само воскресенье, и без неё правило закрыло бы остаток того дня задним
 *   числом — по стопу, сделанному до его появления (так уже было с правилами #20/#21).
 * - **Пятница** (запрос пользователя от 07.12.2026, вместе с возвращением пятницы в
 *   торговлю — см. DAY_OFF_WEEKDAYS). Отсечки по дате ей не нужно: правило выкачено в
 *   понедельник, до ближайшей пятницы ещё четыре дня, а дневные блокировки считаются по
 *   счётчикам текущего дня и задним числом не срабатывают.
 */
const FIRST_STOP_CLOSES_DAY: Record<number, { inDay: string; sinceDay: string }> = {
  0: { inDay: "в воскресенье", sinceDay: "2026-11-23" },
  5: { inDay: "в пятницу", sinceDay: "2026-12-07" },
};

/**
 * Правило #23: в эти дни ПЕРВАЯ сделка дня, закрытая стопом, закрывает торговлю до
 * следующего дня. Решает только первая сделка: стоп второй или третьей день этим
 * правилом не закрывает (в отличие от субботы, где день закрывает любой стоп, правило
 * #17). Исход — фактический: стоп, уведённый в прибыль, — тейк, а отметка «как закрылась
 * бы» сюда не доходит (см. history/outcome.ts).
 */
export function evaluateFirstStopClosesDayBlock(
  now: Date,
  /** Первая закрытая сделка текущего торгового дня; null — сделок сегодня ещё нет. */
  firstTrade: { outcome: TradeOutcome } | null,
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
  /** Ключ текущего торгового дня — от него считаются день недели и отсечка включения. */
  dayKey: string,
): Block | null {
  const weekday = weekdayOfDayKey(dayKey);
  if (weekday === null) return null;
  const rule = FIRST_STOP_CLOSES_DAY[weekday];
  if (!rule || dayKey < rule.sinceDay) return null;
  if (firstTrade === null || firstTrade.outcome !== "sl") return null;
  return {
    type: "first_stop_closes_day",
    reason: `Стоп первой сделкой ${rule.inDay} — день закрыт`,
    until: getNextResetAt(now, config.resetHour, config.tzOffsetMinutes),
  };
}

/**
 * Правило #11 (15.09.2026): если ПРЕДЫДУЩАЯ закрытая сделка — стоп, следующую нельзя
 * открывать с целью дальше R/R 1/2. После убытка дальние цели — это попытка отыграться
 * одним входом; ближняя цель повышает шанс закрыть серию в плюс.
 */
export const MAX_RR_AFTER_STOP = 2;

/**
 * Допуск при сравнении с порогом: цена TP вводится вручную и после округления шага цены
 * биржи может дать 2.01R вместо ровно 2R — это та же цель, а не «дальше 1/2».
 */
export const RR_LIMIT_TOLERANCE = 0.05;

/**
 * Можно ли ставить тейк с таким R/R. previousWasStop берётся из исхода последней закрытой
 * сделки (history/outcome.ts): стоп, уведённый в прибыль, тейком и считается — ограничение
 * после него не включается.
 */
export function isTpRatioAllowed(ratio: number | null, previousWasStop: boolean): boolean {
  if (!previousWasStop || ratio === null) return true;
  return ratio <= MAX_RR_AFTER_STOP + RR_LIMIT_TOLERANCE;
}

/**
 * Дневные лимиты считаются по сумме результатов закрытых сделок дня (−2R) и по
 * счётчикам исходов (стопы, тейки). Порога на стороне прибыли больше нет: с 25.10.2026
 * прибыль день не закрывает (кроме ПН и ПТ, правило #16).
 */

/**
 * Текст блокировки по стопам дня — факт и зачем пауза, без лишних обещаний: выходные
 * дают отдельные правила #20/#21 (risk/streakDaysOff.ts) со своими текстами.
 *
 * Два захода правок по кейсу 01–02.10.2026:
 * 1. Убрано «Стоп при активной серии» — лимит стопов дня фиксируется на НАЧАЛО дня, из-за
 *    чего текст появлялся и тогда, когда тейк того же дня серию уже обнулил, и обещал
 *    выходного, которого не будет.
 * 2. Вместо «торговля возобновится после сброса дня» — зачем эта пауза нужна (просьба
 *    пользователя). Когда торговля откроется, и так видно: под причиной идёт таймер.
 * 3. Укорочено до двух строк на iPhone: первый вариант этой же правки занимал четыре.
 */
function dailyStopLossesReason(slCount: number, weekdayLabel: string | null): string {
  // В ПН, ВТ, ПТ и СБ день закрывает один стоп — называем причину прямо, иначе текст
  // выглядел бы как обычная пауза после стопа, после которой можно торговать дальше.
  // Лимит стопов у всех этих дней общий; различаются они судьбой тейков (takeClosesDay).
  // Предлог уже внутри подписи («в субботу», «во вторник») — см. WeekdayLimitRule.inDay.
  if (weekdayLabel !== null && slCount === 1) {
    return `Стоп ${weekdayLabel} — на сегодня всё`;
  }
  const fact = slCount === 1 ? "Стоп" : `${slCount} стопа за день`;
  return `${fact} — дадим себе и графику расторговаться`;
}

export function evaluateDailyLimitBlocks(
  now: Date,
  counters: DailyLimitCounters,
  config: RiskLimitsConfig,
  /**
   * Ключ торгового дня (risk/tradingDay.ts). Передан — учитываем правила дня недели:
   * в ПН и ПТ день закрывает один стоп — и один тейк (#16), в СБ — один стоп (#17).
   */
  dayKey?: string,
): Block[] {
  const blocks: Block[] = [];
  const until = getNextResetAt(now, config.resetHour, config.tzOffsetMinutes);

  // Подпись дня недели заполнена ровно в те дни, где правила #16 и #17 ужесточают лимит
  // стопов, поэтому отдельная проверка лимита не нужна.
  const weekdayLabel = dayKey ? singleStopWeekdayLabel(dayKey) : null;
  const effectiveStopLimit = dayKey ? dayStopLimitForDayKey(dayKey) : DAILY_STOP_LOSS_LIMIT;
  const takeLimit = dayKey ? dayTakeLimitForDayKey(dayKey) : null;

  if (counters.sumR <= config.dailyLossLimitR) {
    blocks.push({
      type: "daily_loss",
      reason: `Дневной лимит ${config.dailyLossLimitR}R достигнут`,
      until,
    });
  }
  if (counters.slCount >= effectiveStopLimit) {
    blocks.push({
      type: "daily_stop_losses",
      reason: dailyStopLossesReason(counters.slCount, weekdayLabel),
      until,
    });
  }
  // Лимит тейков непустой только в ПН и ПТ (в СБ его нет), поэтому подпись дня тут есть.
  if (takeLimit !== null && counters.tpCount >= takeLimit) {
    blocks.push({
      type: "daily_take_profits",
      reason: `Тейк ${weekdayLabel} — на сегодня достаточно`,
      until,
    });
  }
  if (counters.slCount >= 1 && counters.tpCount >= 1) {
    blocks.push({
      type: "daily_mixed_outcomes",
      reason: "Тейк и стоп за день — хватит",
      until,
    });
  }
  return blocks;
}

/**
 * Добровольная пауза «поберечь депозит до лучшего входа» (правило пользователя от
 * 18.09.2026, с 20.09.2026 ставится кнопкой на дашборде): два часа без входов. Смысл —
 * дать себе простой способ подстраховаться, когда чувствуешь, что момент не твой:
 * импульсивная сделка стоит дороже пропущенной.
 */
export const VOLUNTARY_PAUSE_MINUTES = 120;

export function buildVoluntaryPauseBlock(now: Date): Block {
  const hours = VOLUNTARY_PAUSE_MINUTES / 60;
  return {
    type: "voluntary_pause",
    reason: `Бережём депозит — пауза ${hours} часа`,
    until: new Date(now.getTime() + VOLUNTARY_PAUSE_MINUTES * 60_000),
  };
}

/**
 * Правило #25 (просьба пользователя от 10.12.2026): круглые кнопки на главном экране,
 * которыми пользователь сам закрывает себе торговлю.
 *
 * - «Гулять» — весь текущий торговый день: до ближайшего сброса (07:00).
 * - «Валерьянка» — до 17:00 тоже только текущий день (окно 13:00–17:00 пользователь
 *   отнесла к «только сегодня»); с 17:00 и до конца торгового дня — сегодня и весь
 *   завтрашний день, до сброса через сутки. Ночь до 07:00 — тот же торговый день, что и
 *   вечер, поэтому нажатие в 02:00 тоже закрывает и завтрашний день.
 *
 * Одно нажатие, без подтверждения (выбор пользователя), снять до срока нельзя — как и
 * паузу #13: решение «на сегодня хватит» не должно пересматриваться в моменте.
 */
export type SelfDayOffKind = "valerian" | "walk";

/** С этого часа (таймзона риск-плана) «Валерьянка» закрывает ещё и завтрашний день. */
export const VALERIAN_TWO_DAYS_FROM_HOUR = 17;

const DAY_MS = 24 * 60 * 60_000;

/** Наступил ли вечер торгового дня: от VALERIAN_TWO_DAYS_FROM_HOUR и до сброса. */
function isTradingDayEvening(now: Date, resetHour: number, tzOffsetMinutes: number): boolean {
  const hoursSinceReset = (getLocalHour(now, tzOffsetMinutes) - resetHour + 24) % 24;
  const eveningFrom = (VALERIAN_TWO_DAYS_FROM_HOUR - resetHour + 24) % 24;
  return hoursSinceReset >= eveningFrom;
}

export function buildSelfDayOffBlock(
  kind: SelfDayOffKind,
  now: Date,
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
): Block {
  const endOfToday = getNextResetAt(now, config.resetHour, config.tzOffsetMinutes);
  if (kind === "walk") {
    return { type: "walk", reason: "Гуляем — на сегодня торговля закрыта", until: endOfToday };
  }
  if (isTradingDayEvening(now, config.resetHour, config.tzOffsetMinutes)) {
    return {
      type: "valerian",
      reason: "Валерьянка — торговля закрыта на сегодня и завтра",
      until: new Date(endOfToday.getTime() + DAY_MS),
    };
  }
  return { type: "valerian", reason: "Валерьянка — на сегодня торговля закрыта", until: endOfToday };
}

/**
 * Кулдаун после закрытой сделки — антиовертрейдинг. После ТЕЙКА паузы нет (правило
 * пользователя от 26.09.2026): пауза нужна, чтобы не отыгрываться после неудачи, а
 * сработавший план — не та ситуация, от которой надо остывать. После стопа, безубытка
 * и ручного/внешнего закрытия пауза прежняя.
 *
 * «Тейк» здесь — исход по экономике сделки (history/outcome.ts), тот же, которым
 * оперируют дневные лимиты и статистика: стоп, уведённый в прибыль, — это тоже тейк.
 * Иначе история показывала бы «тейк», а движок держал бы паузу как после стопа.
 */
export function evaluateCooldownBlock(
  now: Date,
  lastTradeClosedAt: Date | null,
  cooldownMinutes: number,
  lastTradeOutcome: TradeOutcome | null,
): Block | null {
  if (!lastTradeClosedAt) return null;
  if (lastTradeOutcome === "tp") return null;
  const until = new Date(lastTradeClosedAt.getTime() + cooldownMinutes * 60_000);
  if (until <= now) return null;
  return {
    type: "cooldown",
    reason: "Пауза после сделки — не отыгрываемся",
    until,
  };
}

/**
 * Правило #9: по активу, закрытому сегодня по стопу (closeReason === "sl"), повторный
 * вход запрещён до сброса торгового дня. Другие активы остаются доступны. Manual / TP /
 * external это правило не включают.
 */
export function evaluateAssetSlBlocks(
  now: Date,
  slSymbols: string[],
  config: Pick<RiskLimitsConfig, "resetHour" | "tzOffsetMinutes">,
): Block[] {
  if (slSymbols.length === 0) return [];
  const until = getNextResetAt(now, config.resetHour, config.tzOffsetMinutes);
  const unique = [...new Set(slSymbols.filter((s) => s.length > 0))];
  return unique.map((symbol) => ({
    type: "asset_sl_today" as const,
    symbol,
    reason: `По ${displaySymbol(symbol)} уже был стоп сегодня — повторный вход завтра`,
    until,
  }));
}

/**
 * При нескольких ГЛОБАЛЬНЫХ блокировках действует самая длинная (docs/RISK_ENGINE.md).
 * asset_sl_today сюда не передавать — они per-asset и не закрывают день целиком.
 */
export function pickEffectiveBlock(blocks: Block[]): Block | null {
  const global = blocks.filter(isGlobalBlock);
  if (global.length === 0) return null;
  return global.reduce((longest, current) => (current.until > longest.until ? current : longest));
}
