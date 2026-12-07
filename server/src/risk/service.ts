import { getPositions, type BingXCredentials } from "../bingx/client.js";
import { ensureSeedRiskLevels, listRiskLevelDefs } from "../db/repositories/riskLevels.js";
import { getOrCreateRiskState, updateRiskState } from "../db/repositories/riskState.js";
import {
  getDailySumR,
  addTradeResultToDailyStats,
  replaceDailyStats,
} from "../db/repositories/dailyStats.js";
import { listActiveLocks, replaceManagedLocks } from "../db/repositories/riskLocks.js";
import { getRiskSettings } from "../db/repositories/settings.js";
import {
  getActiveTrade,
  getLastClosedTrade,
  listAllClosedTrades,
  updateTrade,
} from "../db/repositories/trades.js";
import { computeRiskUsd, parseRRRatio } from "../trades/math.js";
import { computeResult } from "../trades/result.js";
import { applyTradeResult, computeMaxQuantity, getLevelDef, riskSizeToleranceRatio } from "./ladder.js";
import { evaluateManualTradingBlock } from "./manualBlocksService.js";
import { stopDistanceLimitsFrom, type StopDistanceLimits } from "./stopDistance.js";
import {
  createRequirementsForLevelUp,
  listPendingWithdrawalRequirements,
} from "../withdrawals/service.js";
import { withdrawalBlockReason } from "./withdrawals.js";
import {
  buildDayOffBlock,
  evaluateAssetSlBlocks,
  evaluateCooldownBlock,
  evaluateDailyLimitBlocks,
  evaluateFirstTradeStrongTpBlock,
  evaluateFirstStopClosesDayBlock,
  evaluateWeekdayOffPlanCloseBlock,
  isGlobalBlock,
  isStrongTakeProfit,
  MAX_RR_AFTER_STOP,
  pickEffectiveBlock,
  type Block,
  type BlockType,
} from "./limits.js";
import {
  buildStreakDayOffBlock,
  computeEdgeStopsTrigger,
  computeTakeStreakTrigger,
  EDGE_STOPS_REASON,
  EDGE_STOPS_REASON_NO_DAY_OFF,
  TAKE_STREAK_REASON,
  TAKE_STREAK_REASON_NO_DAY_OFF,
  type OutcomeDay,
} from "./streakDaysOff.js";
import { getTradingDayKey } from "./tradingDay.js";
import { resolveTradeOutcome, type TradeOutcome } from "../history/outcome.js";

/** Исход закрытой сделки по строке БД — единая трактовка со статистикой (history/outcome.ts). */
function outcomeOfTrade(trade: {
  closeReason: string | null;
  entryPrice: string | null;
  slPrice: string | null;
  side: string;
  resultR: string | null;
  statsOutcome: string | null;
}): TradeOutcome {
  // intuitiveOutcome сюда НЕ передаётся сознательно: правила риск-движка (лимиты дня,
  // серии #20/#21, первая сделка #22/#23) считают фактические стопы и тейки. Отметка
  // «как закрылась бы» — для статистики (history/outcome.ts), иначе она задним числом
  // закрывала бы дни.
  return resolveTradeOutcome(
    {
      closeReason: trade.closeReason,
      entryPrice: trade.entryPrice !== null ? Number(trade.entryPrice) : null,
      slPrice: trade.slPrice !== null ? Number(trade.slPrice) : null,
      side: trade.side,
      statsOutcome: trade.statsOutcome,
    },
    trade.resultR !== null ? Number(trade.resultR) : 0,
  );
}

export class RiskBlockedError extends Error {
  constructor(
    message: string,
    public readonly until: Date | null = null,
  ) {
    super(message);
    this.name = "RiskBlockedError";
  }
}

export async function ensureRiskSeeded(): Promise<void> {
  await ensureSeedRiskLevels();
  await getOrCreateRiskState();
}

export type RiskLockView = {
  type: string;
  reason: string;
  until: string;
  symbol?: string;
};

export type RiskSnapshot = {
  currentLevel: number;
  levelRiskUsd: number;
  accumulatedR: number;
  requiredR: number | null;
  dailySumR: number;
  hasActiveTrade: boolean;
  /** Глобальные блокировки — скрывают форму открытия. */
  activeLocks: RiskLockView[];
  /** Per-asset: символы со стопом сегодня — форма остаётся, вход в эти активы запрещён. */
  assetSlLocks: RiskLockView[];
  /**
   * Максимальный R/R тейка для новой сделки: 2 после стопа (правило #11), иначе null —
   * без ограничения. UI прячет дальние пресеты, сервер проверяет то же при постановке TP.
   */
  maxTpRatio: number | null;
  /**
   * Незакрытые выводы прибыли по уровням (правило #12). Пока список не пуст, открытие
   * сделок запрещено — UI показывает отдельную панель с суммой и подтверждением вывода.
   */
  pendingWithdrawals: { id: number; level: number; requiredUsd: number }[];
  /**
   * Границы расстояния до стопа (правило от 18.10.2026): форма проверяет их живьём, пока
   * пользователь вводит SL, а сервер — ещё раз перед отправкой ордера.
   */
  stopDistance: StopDistanceLimits;
};

function toLockView(lock: {
  type: string;
  reason: string;
  until: Date;
  symbol: string | null;
}): RiskLockView {
  return {
    type: lock.type,
    reason: lock.reason,
    until: lock.until.toISOString(),
    ...(lock.symbol ? { symbol: lock.symbol } : {}),
  };
}

/**
 * Закрылась ли ПОСЛЕДНЯЯ сделка реальным стопом (правило #11). Исход берётся общей
 * функцией (history/outcome.ts): стоп, уведённый в прибыль, — это тейк, ограничение
 * после него не нужно. Считается через границы дня намеренно НЕ ограничено: правило про
 * «следующий вход после убытка», а не про календарный день.
 */
export async function previousTradeWasStop(): Promise<boolean> {
  const last = await getLastClosedTrade();
  return last !== null && outcomeOfTrade(last) === "sl";
}

export async function getRiskSnapshot(): Promise<RiskSnapshot> {
  const now = new Date();
  const [stateRow, levels, settings, activeTrade, locks, manualBlock, lastWasStop, pendingWithdrawals] =
    await Promise.all([
      getOrCreateRiskState(),
      listRiskLevelDefs(),
      getRiskSettings(),
      getActiveTrade(),
      listActiveLocks(now),
      evaluateManualTradingBlock(now),
      previousTradeWasStop(),
      listPendingWithdrawalRequirements(),
    ]);

  const dayKey = getTradingDayKey(now, settings.resetHour, settings.tzOffsetMinutes);
  const dailySumR = await getDailySumR(dayKey);
  const levelDef = getLevelDef(levels, stateRow.currentLevel);

  const globalLocks = locks.filter((l) => isGlobalBlock(l));
  const assetSlLocks = locks.filter((l) => l.type === "asset_sl_today");
  // Ручная блокировка не лежит в risk_locks (часы повторяются каждый день, окна заданы
  // наперёд) — досчитываем её здесь и кладём в общий список, чтобы UI не знал про
  // разницу в источнике.
  // Выходной день недели (правило #19) — туда же: он тоже не хранится в risk_locks, а
  // выводится из ключа торгового дня.
  const dayOffBlock = buildDayOffBlock(now, dayKey, settings);
  const manualLocks = [manualBlock, dayOffBlock]
    .filter((block): block is Block => block !== null)
    .map((block) => ({ ...block, symbol: null }));

  return {
    currentLevel: stateRow.currentLevel,
    levelRiskUsd: levelDef?.riskUsd ?? 0,
    accumulatedR: Number(stateRow.accumulatedR),
    requiredR: levelDef?.requiredR ?? null,
    dailySumR,
    hasActiveTrade: activeTrade !== null,
    activeLocks: [...globalLocks, ...manualLocks].map(toLockView),
    assetSlLocks: assetSlLocks.map(toLockView),
    maxTpRatio: lastWasStop ? MAX_RR_AFTER_STOP : null,
    pendingWithdrawals,
    // Минимум в снапшоте пуст намеренно: он у каждого актива свой (assets.minStopPct в
    // ответе дашборда), и клиент подставляет его по выбранному активу. Здесь — только
    // общие тумблер и максимум.
    stopDistance: stopDistanceLimitsFrom(settings, null),
  };
}

/**
 * Бросает RiskBlockedError, если открывать новую сделку сейчас нельзя. Кроме сделки,
 * уже отслеживаемой в БД, и активных блокировок, проверяет реальные позиции на BingX —
 * пользователь мог открыть позицию вручную на самой бирже, минуя приложение. Пока на
 * аккаунте есть хоть одна открытая позиция (наша или сторонняя), параллельно открывать
 * новую нельзя — иначе фактический риск на счету перестанет соответствовать риск-плану.
 * Проверка BingX best-effort: если REST недоступен, не блокируем открытие только из-за
 * этого — остальные проверки (БД, локи) продолжают действовать как обычно.
 *
 * @param symbol — актив, который пользователь пытается открыть (нужен для правила #9).
 */
export async function checkCanOpenTrade(
  credentials: BingXCredentials | null,
  symbol: string,
): Promise<void> {
  const activeTrade = await getActiveTrade();
  if (activeTrade) {
    throw new RiskBlockedError("Уже есть активная сделка");
  }

  // Вывод прибыли по уровням (правило #12) проверяем раньше локов: это не «подожди
  // столько-то», а действие, без которого торговля не продолжается.
  const pendingWithdrawals = await listPendingWithdrawalRequirements();
  const withdrawalReason = withdrawalBlockReason(pendingWithdrawals);
  if (withdrawalReason) {
    throw new RiskBlockedError(withdrawalReason);
  }

  const now = new Date();
  const [locks, manualBlock, settings] = await Promise.all([
    listActiveLocks(),
    evaluateManualTradingBlock(now),
    getRiskSettings(),
  ]);
  const globalCandidates: Block[] = locks.map((l) => ({
    type: l.type as BlockType,
    reason: l.reason,
    until: l.until,
    symbol: l.symbol ?? undefined,
  }));
  if (manualBlock) {
    globalCandidates.push(manualBlock);
  }
  const dayOffBlock = buildDayOffBlock(
    now,
    getTradingDayKey(now, settings.resetHour, settings.tzOffsetMinutes),
    settings,
  );
  if (dayOffBlock) {
    globalCandidates.push(dayOffBlock);
  }
  const effective = pickEffectiveBlock(globalCandidates);
  if (effective) {
    throw new RiskBlockedError(effective.reason, effective.until);
  }

  const assetLock = locks.find((l) => l.type === "asset_sl_today" && l.symbol === symbol);
  if (assetLock) {
    throw new RiskBlockedError(assetLock.reason, assetLock.until);
  }

  if (credentials) {
    // Ошибку биржи здесь не превращаем в отказ открыть сделку: проверка — страховка от
    // позиции, открытой мимо приложения, и при недоступном BingX торговлю не блокируем.
    // Но в лог причина уходит обязательно: это первый признак того, что подписанные
    // запросы перестали работать (сменился IP в белом списке ключа, истёк ключ).
    const positions = await getPositions(credentials).catch((error: unknown) => {
      console.warn(
        "[risk] проверка позиций на BingX не удалась:",
        error instanceof Error ? `${error.name}: ${error.message}` : error,
      );
      return [];
    });
    const openPosition = positions.find((p) => Number(p.positionAmt) !== 0);
    if (openPosition) {
      throw new RiskBlockedError(
        `На BingX уже открыта позиция по ${openPosition.symbol.replace(/-USDT$/, "")} — она была открыта не через приложение. Закройте её, прежде чем открывать новую сделку.`,
      );
    }
  }
}

/**
 * Допустимое отклонение риска сделки от плана текущего уровня — в обе стороны.
 * Риск-план задаёт конкретную сумму 1R не просто как потолок, а как ориентир.
 * Единый ±8% на всех уровнях (см. riskSizeToleranceRatio).
 *
 * @deprecated Используйте riskSizeToleranceRatio(level).
 */
export const RISK_SIZE_TOLERANCE_RATIO = 0.08;

/** Бросает RiskBlockedError, если риск сделки выходит за пределы ±допуск от 1R текущего уровня. */
export async function checkVolumeRisk(currentPrice: number, slPrice: number, quantity: number): Promise<void> {
  const [stateRow, levels] = await Promise.all([getOrCreateRiskState(), listRiskLevelDefs()]);
  const levelDef = getLevelDef(levels, stateRow.currentLevel);
  if (!levelDef) {
    return;
  }

  const toleranceRatio = riskSizeToleranceRatio(stateRow.currentLevel);
  const riskUsd = computeRiskUsd(currentPrice, slPrice, quantity);
  const minAllowed = levelDef.riskUsd * (1 - toleranceRatio);
  const maxAllowed = levelDef.riskUsd * (1 + toleranceRatio);
  const tolerancePct = Math.round(toleranceRatio * 100);

  if (riskUsd > maxAllowed) {
    const targetQuantity = computeMaxQuantity(currentPrice, slPrice, levelDef.riskUsd);
    throw new RiskBlockedError(
      `Риск сделки ${riskUsd.toFixed(2)} USDT выше плана ${levelDef.riskUsd} USDT (допуск ±${tolerancePct}%). Уменьшите объём до ≈${targetQuantity.toFixed(4)}`,
    );
  }
  if (riskUsd < minAllowed) {
    const targetQuantity = computeMaxQuantity(currentPrice, slPrice, levelDef.riskUsd);
    throw new RiskBlockedError(
      `Риск сделки ${riskUsd.toFixed(2)} USDT ниже плана ${levelDef.riskUsd} USDT (допуск ±${tolerancePct}%). Увеличьте объём до ≈${targetQuantity.toFixed(4)}`,
    );
  }
}

/**
 * Постфактум-учёт результата закрытой сделки: прогресс лестницы уровней, дневной
 * агрегат и пересборка активных блокировок (кулдаун + дневные лимиты + per-asset SL).
 * Риск-движок никогда не закрывает сделки сам — эта функция вызывается ПОСЛЕ
 * фактического закрытия.
 */
export async function recordTradeClose(input: {
  closedAt: Date;
  resultR: number;
  closeReason: string;
  /** Символ закрытой сделки — для правила #9 (повторный вход после стопа). */
  symbol: string;
  /** Пресет R/R сделки — для страховки дневного лимита +3R при тейке по плану ≥ 1:3. */
  rrPreset?: string | null;
  /** Вход/стоп/сторона — чтобы отличить реальный стоп от стопа, уведённого в прибыль. */
  entryPrice?: number | null;
  slPrice?: number | null;
  side?: string;
}): Promise<void> {
  const settings = await getRiskSettings();
  const dayKey = getTradingDayKey(input.closedAt, settings.resetHour, settings.tzOffsetMinutes);

  const [stateRow, levels] = await Promise.all([getOrCreateRiskState(), listRiskLevelDefs()]);
  const nextState = applyTradeResult(
    { currentLevel: stateRow.currentLevel, accumulatedR: Number(stateRow.accumulatedR) },
    input.resultR,
    levels,
  );
  await updateRiskState(stateRow.id, nextState);

  // Уровень пройден — появляется обязательный вывод прибыли (правило #12). Best-effort:
  // сбой записи не должен мешать зафиксировать результат уже закрытой сделки.
  if (nextState.currentLevel > stateRow.currentLevel) {
    await createRequirementsForLevelUp(
      stateRow.currentLevel,
      nextState.currentLevel,
      input.closedAt,
    ).catch(() => {});
  }

  const resultRForDaily = resultRForDailyStats(
    input.closeReason,
    input.resultR,
    input.rrPreset,
    settings.dailyProfitLimitR,
  );

  const outcome = resolveTradeOutcome(
    {
      closeReason: input.closeReason,
      entryPrice: input.entryPrice ?? null,
      slPrice: input.slPrice ?? null,
      side: input.side ?? "",
    },
    input.resultR,
  );

  const dailyStatsRow = await addTradeResultToDailyStats(dayKey, {
    resultR: resultRForDaily,
    outcome,
  });

  const slSymbols = await listDaySlSymbols(dayKey, settings.resetHour, settings.tzOffsetMinutes);
  const allClosed = await listAllClosedTrades();
  const historyDays = toOutcomeDays(allClosed, settings);
  const blocks = buildManagedBlocks({
    now: input.closedAt,
    counters: {
      sumR: Number(dailyStatsRow.sumR),
      slCount: dailyStatsRow.slCount,
      tpCount: dailyStatsRow.tpCount,
    },
    lastTradeClosedAt: input.closedAt,
    lastTradeOutcome: outcome,
    historyDays,
    firstTradeToday: firstTradeOfDay(allClosed, dayKey, settings),
    slSymbols,
    settings,
  });
  await replaceManagedLocks(blocks);
}

/**
 * R для дневного агрегата: при тейке с планом ≥ цели дня (+3R) не меньше цели —
 * страховка от комиссий и старого недоучёта partial.
 */
function resultRForDailyStats(
  closeReason: string | null,
  resultR: number,
  rrPreset: string | null | undefined,
  dailyProfitLimitR: number,
): number {
  const plannedRatio = rrPreset ? parseRRRatio(rrPreset) : null;
  if (closeReason === "tp" && plannedRatio !== null && plannedRatio >= dailyProfitLimitR) {
    return Math.max(resultR, dailyProfitLimitR);
  }
  return resultR;
}

/**
 * Первая закрытая сделка торгового дня `dayKey` — вход правил #22 («тейк 2R первой
 * сделкой закрывает день»), #23 («стоп первой сделкой») и #24 («закрытие не по плану в
 * ПН»). null — сделок в этот день ещё нет.
 *
 * `offPlan` — сделка закрыта мимо своих SL/TP (вручную в приложении, кнопкой или на
 * бирже): то же «интуитивное вмешательство», что подкрашено розовым в истории. Признак
 * берётся по closeReason, а НЕ по исходу: стоп, доехавший до безубытка, — плановое
 * закрытие, хотя его исход и не «sl».
 */
function firstTradeOfDay(
  trades: {
    closedAt: Date | string | null;
    closeReason: string | null;
    entryPrice: string | null;
    slPrice: string | null;
    side: string;
    resultR: string | null;
    statsOutcome: string | null;
  }[],
  dayKey: string,
  settings: { resetHour: number; tzOffsetMinutes: number },
): { outcome: TradeOutcome; resultR: number; offPlan: boolean } | null {
  let first:
    | { closedAtMs: number; outcome: TradeOutcome; resultR: number; offPlan: boolean }
    | null = null;
  for (const trade of trades) {
    if (!trade.closedAt) continue;
    const closedAt = new Date(trade.closedAt);
    const closedAtMs = closedAt.getTime();
    if (!Number.isFinite(closedAtMs)) continue;
    if (getTradingDayKey(closedAt, settings.resetHour, settings.tzOffsetMinutes) !== dayKey) continue;
    if (first === null || closedAtMs < first.closedAtMs) {
      first = {
        closedAtMs,
        outcome: outcomeOfTrade(trade),
        resultR: Number(trade.resultR) || 0,
        offPlan: trade.closeReason !== "tp" && trade.closeReason !== "sl",
      };
    }
  }
  return first
    ? { outcome: first.outcome, resultR: first.resultR, offPlan: first.offPlan }
    : null;
}

/**
 * История закрытых сделок, сгруппированная по торговым дням, — вход правил #20 и #21
 * (risk/streakDaysOff.ts). Дни по возрастанию, исходы внутри дня — по времени закрытия.
 */
function toOutcomeDays(
  trades: {
    closedAt: Date | string | null;
    closeReason: string | null;
    entryPrice: string | null;
    slPrice: string | null;
    side: string;
    resultR: string | null;
    statsOutcome: string | null;
  }[],
  settings: { resetHour: number; tzOffsetMinutes: number },
): OutcomeDay[] {
  const byDay = new Map<string, { closedAtMs: number; outcome: TradeOutcome }[]>();
  for (const trade of trades) {
    if (!trade.closedAt) continue;
    const closedAt = new Date(trade.closedAt);
    const closedAtMs = closedAt.getTime();
    if (!Number.isFinite(closedAtMs)) continue;
    const dayKey = getTradingDayKey(closedAt, settings.resetHour, settings.tzOffsetMinutes);
    const list = byDay.get(dayKey) ?? [];
    list.push({ closedAtMs, outcome: outcomeOfTrade(trade) });
    byDay.set(dayKey, list);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dayKey, items]) => ({
      dayKey,
      outcomes: items.sort((a, b) => a.closedAtMs - b.closedAtMs).map((item) => item.outcome),
    }));
}

type RiskSettingsLike = {
  cooldownMinutes: number;
  dailyLossLimitR: number;
  dailyProfitLimitR: number;
  resetHour: number;
  tzOffsetMinutes: number;
};

/** Собирает управляемые локи: дневные лимиты + кулдаун + per-asset стопы дня. */
function buildManagedBlocks(input: {
  now: Date;
  counters: { sumR: number; slCount: number; tpCount: number };
  lastTradeClosedAt: Date | null;
  /** Исход последней закрытой сделки — после тейка кулдауна нет (см. evaluateCooldownBlock). */
  lastTradeOutcome: TradeOutcome | null;
  /** Вся история закрытых сделок по дням (toOutcomeDays) — вход правил #20 и #21. */
  historyDays: OutcomeDay[];
  /** Первая закрытая сделка текущего дня — вход правил #22, #23 и #24; null — сделок ещё нет. */
  firstTradeToday: { outcome: TradeOutcome; resultR: number; offPlan: boolean } | null;
  slSymbols: string[];
  settings: RiskSettingsLike;
}): Block[] {
  // Ключ дня нужен правилу #16 (ПН/ПТ — один стоп): лимит считается от дня недели самого
  // ТОРГОВОГО дня, а не календарного — ночь до 07:00 ещё относится к вчерашнему.
  const dayKey = getTradingDayKey(input.now, input.settings.resetHour, input.settings.tzOffsetMinutes);
  const blocks: Block[] = evaluateDailyLimitBlocks(input.now, input.counters, input.settings, dayKey);
  // Выходные после серий (правила #20 и #21, risk/streakDaysOff.ts): день закрыт и
  // следующий тоже. Чистый пересчёт из истории при каждой сборке, без хранимого состояния.
  const takeStreakBlock = buildStreakDayOffBlock(
    input.now,
    computeTakeStreakTrigger(input.historyDays),
    { type: "take_streak", reason: TAKE_STREAK_REASON, reasonWithoutDayOff: TAKE_STREAK_REASON_NO_DAY_OFF },
    input.settings,
  );
  if (takeStreakBlock) {
    blocks.push(takeStreakBlock);
  }
  const edgeStopsBlock = buildStreakDayOffBlock(
    input.now,
    computeEdgeStopsTrigger(input.historyDays, dayKey),
    { type: "edge_stops", reason: EDGE_STOPS_REASON, reasonWithoutDayOff: EDGE_STOPS_REASON_NO_DAY_OFF },
    input.settings,
  );
  if (edgeStopsBlock) {
    blocks.push(edgeStopsBlock);
  }
  // Правило #22: первая сделка дня закрыта тейком ≥ 2R — день закрыт.
  const firstStrongTpBlock = evaluateFirstTradeStrongTpBlock(
    input.now,
    input.firstTradeToday,
    input.settings,
    dayKey,
  );
  if (firstStrongTpBlock) {
    blocks.push(firstStrongTpBlock);
  }
  // Правило #24: в ПН и ВТ первая сделка закрыта не по плану — день всё равно закрыт.
  const offPlanCloseBlock = evaluateWeekdayOffPlanCloseBlock(
    input.now,
    input.firstTradeToday,
    input.settings,
    dayKey,
  );
  if (offPlanCloseBlock) {
    blocks.push(offPlanCloseBlock);
  }
  // Правило #23: первая сделка дня закрыта стопом — день закрыт (ПТ и ВС).
  const firstStopClosesDayBlock = evaluateFirstStopClosesDayBlock(
    input.now,
    input.firstTradeToday,
    input.settings,
    dayKey,
  );
  if (firstStopClosesDayBlock) {
    blocks.push(firstStopClosesDayBlock);
  }
  const cooldownBlock = evaluateCooldownBlock(
    input.now,
    input.lastTradeClosedAt,
    input.settings.cooldownMinutes,
    input.lastTradeOutcome,
  );
  if (cooldownBlock) {
    blocks.push(cooldownBlock);
  }
  blocks.push(...evaluateAssetSlBlocks(input.now, input.slSymbols, input.settings));
  return blocks;
}

/**
 * Символы сделок текущего торгового дня, закрытых РЕАЛЬНЫМ стопом (правило #9).
 * Стоп, уведённый в прибыль, актив не блокирует: перезаход после прибыльной сделки —
 * не «настаивание на своей правоте» после убытка.
 */
async function listDaySlSymbols(
  dayKey: string,
  resetHour: number,
  tzOffsetMinutes: number,
): Promise<string[]> {
  const allClosed = await listAllClosedTrades();
  return allClosed
    .filter((trade) => {
      if (!trade.closedAt || outcomeOfTrade(trade) !== "sl") return false;
      return getTradingDayKey(trade.closedAt, resetHour, tzOffsetMinutes) === dayKey;
    })
    .map((trade) => trade.symbol);
}

/**
 * Пересчитывает дневной агрегат и блокировки за текущий торговый день по факту
 * закрытых сделок. Нужен, чтобы применить исправленный расчёт R (partial) и правило
 * +3R постфактум — без ожидания новой сделки. Идемпотентно, безопасно при каждом старте.
 */
export async function resyncTradingDayRisk(now: Date = new Date()): Promise<{
  dayKey: string;
  tradesCount: number;
  sumR: number;
  tradesFixed: number;
  lockTypes: string[];
}> {
  const settings = await getRiskSettings();
  const dayKey = getTradingDayKey(now, settings.resetHour, settings.tzOffsetMinutes);

  const allClosed = await listAllClosedTrades();
  const dayTrades = allClosed
    .filter((trade) => {
      if (!trade.closedAt) return false;
      return getTradingDayKey(trade.closedAt, settings.resetHour, settings.tzOffsetMinutes) === dayKey;
    })
    .sort((a, b) => {
      const aMs = a.closedAt ? new Date(a.closedAt).getTime() : 0;
      const bMs = b.closedAt ? new Date(b.closedAt).getTime() : 0;
      return aMs - bMs;
    });

  let tradesFixed = 0;
  for (const trade of dayTrades) {
    if (!trade.partialTpFilledAt || trade.closePrice == null) continue;
    const closePrice = Number(trade.closePrice);
    if (!Number.isFinite(closePrice)) continue;
    const { resultR, resultPct } = computeResult(trade, closePrice, null);
    const previous = trade.resultR !== null ? Number(trade.resultR) : null;
    if (previous !== null && Math.abs(previous - resultR) < 0.01) continue;
    await updateTrade(trade.id, { resultR, resultPct });
    trade.resultR = String(resultR);
    trade.resultPct = String(resultPct);
    tradesFixed += 1;
  }

  let sumR = 0;
  let slCount = 0;
  let tpCount = 0;
  // Признак «полного тейка» на блокировки больше не влияет (правило #6 убрано
  // 25.10.2026) — считается только для колонки daily_stats.strong_take_profit.
  let strongTakeProfit = false;
  const slSymbols: string[] = [];

  for (const trade of dayTrades) {
    const rawResultR = trade.resultR !== null ? Number(trade.resultR) : 0;
    if (!Number.isFinite(rawResultR)) continue;
    const resultR = resultRForDailyStats(
      trade.closeReason,
      rawResultR,
      trade.rrPreset,
      settings.dailyProfitLimitR,
    );
    sumR += resultR;
    const outcome = outcomeOfTrade(trade);
    if (outcome === "sl") {
      slCount += 1;
      slSymbols.push(trade.symbol);
    }
    if (outcome === "tp") {
      tpCount += 1;
      if (isStrongTakeProfit(resultR)) {
        strongTakeProfit = true;
      }
    }
  }

  await replaceDailyStats(dayKey, {
    sumR,
    tradesCount: dayTrades.length,
    slCount,
    tpCount,
    strongTakeProfit,
  });

  const lastTrade = dayTrades.length > 0 ? dayTrades[dayTrades.length - 1]! : null;
  const lastClosedAt = lastTrade?.closedAt ?? null;
  const historyDays = toOutcomeDays(allClosed, settings);
  const blocks = buildManagedBlocks({
    now,
    counters: { sumR, slCount, tpCount },
    lastTradeClosedAt: lastClosedAt ? new Date(lastClosedAt) : null,
    lastTradeOutcome: lastTrade ? outcomeOfTrade(lastTrade) : null,
    historyDays,
    firstTradeToday: firstTradeOfDay(allClosed, dayKey, settings),
    slSymbols,
    settings,
  });
  await replaceManagedLocks(blocks);

  return {
    dayKey,
    tradesCount: dayTrades.length,
    sumR,
    tradesFixed,
    lockTypes: blocks.map((b) => b.type),
  };
}
