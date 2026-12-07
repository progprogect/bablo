import { useState } from "react";
import {
  ApiError,
  changeTpPresetRequest,
  closePartialRequest,
  closeTradeRequest,
  setTakeProfitRequest,
} from "../../api/client";
import type { ActiveTradeView, TradeSide } from "../../api/types";
import { formatPrice, formatSignedUsd, trimTrailingZeros } from "../../lib/format";

// До 1/6 (решение от 21.08.2026): дальние цели не используются, при 1/5+ обязательна partial.
const RR_PRESETS = ["1/0.9", "1/1", "1/1.5", "1/1.9", "1/2", "1/3"];
// Пресеты 1/0.9 и 1/1.9 — обычные тейки на 100% объёма (правка 22.11.2026): прежнее
// «выравнивание» с одновременным переносом стопа на −0.9R убрано по просьбе пользователя.
/**
 * Пресеты частичной фиксации — синхрон с server PARTIAL_TP_SELECTABLE_PRESETS (не дальше
 * 1/3). 1/1.9 добавлен 04.12.2026 по просьбе пользователя: у основного тейка он есть с
 * 22.11.2026, а в этом ряду его не было. Показывается, только если основной тейк дальше
 * (см. availablePartialPresets): фиксация обязана быть строго ближе цели.
 */
const PARTIAL_TP_PRESETS = ["1/1", "1/1.9", "1/2", "1/3"];
const PARTIAL_TP_REQUIRED_MIN_RATIO = 5;
/** Допуск сравнения R/R с порогом — синхрон с server RR_LIMIT_TOLERANCE (правило #11). */
const RR_LIMIT_TOLERANCE = 0.05;
const PARTIAL_TP_MAX_RATIO = 3;
/**
 * Цели, на которые тейк открытой сделки меняется кнопками, — синхрон с server
 * TP_CHANGE_PRESETS (просьба пользователя от 08.12.2026: «Поменять TP на 3R» и «на 1R»
 * рядом с автоматическими 2R у шорта).
 */
const TP_CHANGE_PRESETS = ["1/1", "1/2", "1/3"];

/** "1/2" → 2, "1/1.5" → 1.5. Держим в синхроне с server/src/trades/math.ts. */
function parseRRRatio(preset: string): number | null {
  const match = /^1\/(\d+(\.\d+)?)$/.exec(preset);
  return match?.[1] ? Number(match[1]) : null;
}

/** Держим в синхроне с computeTakeProfitPrice в server/src/trades/math.ts. */
function computeTakeProfitPrice(entryPrice: number, slPrice: number, side: TradeSide, ratio: number): number {
  const riskDistance = Math.abs(entryPrice - slPrice);
  const rewardDistance = riskDistance * ratio;
  return side === "long" ? entryPrice + rewardDistance : entryPrice - rewardDistance;
}

/** Без незначащих нулей — так вычисленную по пресету цену удобно чуть подправить вручную. */
function formatComputedPrice(value: number): string {
  return Number(value.toFixed(6)).toString();
}

/**
 * Дистанция 1R, с которой вошли в сделку: riskUsd / объём. Именно от неё считают уровни
 * трейлинг-лестница и ночное правило на сервере — стоп, подтянутый в процессе, её не меняет
 * (riskUsd пересчитывается только выравнивающим пресетом, и это часть настройки входа).
 * Запасной путь для старых сделок без riskUsd — текущая дистанция до стопа.
 */
function entryRiskDistance(trade: ActiveTradeView): number | null {
  const quantity = Number(trade.quantity);
  const riskUsd = trade.riskUsd !== null ? Number(trade.riskUsd) : NaN;
  if (Number.isFinite(riskUsd) && riskUsd > 0 && Number.isFinite(quantity) && quantity > 0) {
    return riskUsd / quantity;
  }
  const entry = Number(trade.entryPrice);
  const sl = trade.slPrice !== null ? Number(trade.slPrice) : NaN;
  if (!Number.isFinite(entry) || !Number.isFinite(sl)) return null;
  const distance = Math.abs(entry - sl);
  return distance > 0 ? distance : null;
}

/**
 * Соотношение риск/прибыль ПО ПЛАНУ ВХОДА (просьба пользователя от 18.09.2026): берём
 * цену тейка, с которой вошли (tpPriceInitial), и исходную дистанцию риска. Раньше цифра
 * считалась от текущих SL/TP, поэтому подтянутый стоп (трейлинг, ночное правило, правило
 * после partial) на глазах превращал план 1/2 в «1/4», хотя сделка не менялась.
 */
function riskRewardRatio(trade: ActiveTradeView): number | null {
  const plannedTp = trade.tpPriceInitial ?? trade.tpPrice;
  if (!plannedTp || !trade.entryPrice) return null;
  const entry = Number(trade.entryPrice);
  const tp = Number(plannedTp);
  const riskDistance = entryRiskDistance(trade);
  if (riskDistance === null || !Number.isFinite(entry) || !Number.isFinite(tp)) return null;
  return Math.abs(tp - entry) / riskDistance;
}

/** PnL по живой цене (USDT-M linear: delta цены × кол-во монет, с учётом направления). */
function computeLivePnl(trade: ActiveTradeView, livePrice: number): number | null {
  const entry = Number(trade.entryPrice);
  const qty = Number(trade.quantity);
  if (!Number.isFinite(entry) || !Number.isFinite(qty)) return null;
  const delta = trade.side === "long" ? livePrice - entry : entry - livePrice;
  return delta * qty;
}

/** Изолированная маржа, выделенная под сделку при открытии (объём × вход / плечо). */
function computeMarginUsd(trade: ActiveTradeView): number | null {
  const entry = Number(trade.entryPrice);
  const qty = Number(trade.quantity);
  if (!Number.isFinite(entry) || !Number.isFinite(qty) || !trade.leverage) return null;
  return (entry * qty) / trade.leverage;
}

/** Потенциальный результат в USDT, если цена дойдёт до заданного уровня (SL/TP). */
function computePotentialPnl(trade: ActiveTradeView, targetPrice: number): number | null {
  const entry = Number(trade.entryPrice);
  const qty = Number(trade.quantity);
  if (!Number.isFinite(entry) || !Number.isFinite(qty)) return null;
  const delta = trade.side === "long" ? targetPrice - entry : entry - targetPrice;
  return delta * qty;
}

/**
 * Профит именно с частичной фиксации 70% — считаем по partialTpQuantity (или 70% объёма),
 * а не по всей позиции: иначе цифра совпадала бы с полным TP и вводила в заблуждение.
 */
function computePartialPotentialPnl(trade: ActiveTradeView, targetPrice: number): number | null {
  const entry = Number(trade.entryPrice);
  const partialQty =
    trade.partialTpQuantity !== null && trade.partialTpQuantity !== undefined
      ? Number(trade.partialTpQuantity)
      : Number(trade.quantity) * 0.7;
  if (!Number.isFinite(entry) || !Number.isFinite(partialQty) || !(partialQty > 0)) return null;
  const delta = trade.side === "long" ? targetPrice - entry : entry - targetPrice;
  return delta * partialQty;
}

export function ActiveTradeCard({
  trade,
  livePrice,
  maxTpRatio,
  onUpdated,
  onClosed,
}: {
  trade: ActiveTradeView;
  livePrice?: number;
  /** Ограничение цели после стопа (правило #11): 2 или null, приходит из риск-снимка. */
  maxTpRatio: number | null;
  onUpdated: (trade: ActiveTradeView) => void;
  onClosed: () => void;
}) {
  const slConfirmed = Boolean(trade.bingxOrderIds?.sl);
  const displayName = trade.symbol.replace(/-USDT$/, "");
  const [isClosing, setIsClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [partialTpWarning, setPartialTpWarning] = useState<string | null>(null);

  const unrealizedProfit = livePrice !== undefined ? computeLivePnl(trade, livePrice) : trade.unrealizedProfit;
  const ratio = riskRewardRatio(trade);
  const riskRewardLabel = ratio !== null ? `1 / ${trimTrailingZeros(ratio)}` : "—";
  const pnlColorClass =
    unrealizedProfit === null
      ? "text-slate-500"
      : unrealizedProfit > 0
        ? "text-emerald-600"
        : unrealizedProfit < 0
          ? "text-red-600"
          : "text-slate-500";
  const marginUsd = computeMarginUsd(trade);
  const potentialLossAtSl = trade.slPrice ? computePotentialPnl(trade, Number(trade.slPrice)) : null;
  const potentialProfitAtTp = trade.tpPrice ? computePotentialPnl(trade, Number(trade.tpPrice)) : null;
  const potentialProfitAtPartial = trade.partialTpPrice
    ? computePartialPotentialPnl(trade, Number(trade.partialTpPrice))
    : null;

  const isFullyConfigured = Boolean(trade.tpPrice);
  // Кнопка «Закрыть сделку» видна всегда (просьба пользователя от 22.11.2026; раньше после
  // настройки TP она пряталась и оставалась только аварийным путём при positionFlat).
  const showCloseButton = true;
  // «Закрыть 70% по рынку и стоп на Б/У» — пока частичная фиксация ещё не исполнялась
  // и позиция реально открыта.
  const showClosePartialButton = isFullyConfigured && !trade.positionFlat && !trade.partialTpFilledAt;
  const [isClosingPartial, setIsClosingPartial] = useState(false);
  /**
   * Инлайн-подтверждение «Вы уверены? да / нет» вместо window.confirm (просьба
   * пользователя от 22.11.2026): системный диалог iOS с «ОК/Отмена» выбивается из
   * приложения, а свой вопрос появляется на месте нажатой строки — вторая строка
   * остаётся видна, и понятно, что именно подтверждаешь.
   */
  const [confirmingAction, setConfirmingAction] = useState<"partial" | "close" | null>(null);

  /**
   * Быстрая смена цели у открытой сделки (просьба пользователя от 08.12.2026). Нужна
   * прежде всего шортам: они открываются с автоматическим тейком 2R, без шага 2, и
   * поменять цель больше негде. Лонгам цель задаёт сам шаг 2, поэтому строка им не нужна.
   *
   * Подтверждения тут нет намеренно, в отличие от закрытий: перестановка тейка обратима
   * одним тапом по соседней кнопке, а цена ждать не будет.
   */
  const [changingPreset, setChangingPreset] = useState<string | null>(null);
  const showTpPresets = trade.side === "short" && isFullyConfigured && !trade.positionFlat;
  const currentRatio = trade.rrPreset ? parseRRRatio(trade.rrPreset) : null;
  const tpPresetOptions = TP_CHANGE_PRESETS.filter((preset) => {
    const ratio = parseRRRatio(preset);
    if (ratio === null || ratio === currentRatio) return false;
    // Правило #11: после стопа цель не дальше 1/2 — сервер откажет, и кнопку лучше не
    // показывать вовсе, чем ловить ею ошибку.
    return maxTpRatio === null || ratio <= maxTpRatio + RR_LIMIT_TOLERANCE;
  });

  async function handleChangeTpPreset(preset: string) {
    setCloseError(null);
    setChangingPreset(preset);
    try {
      const { trade: updated } = await changeTpPresetRequest(trade.id, preset);
      onUpdated({ ...trade, ...updated });
    } catch (err) {
      setCloseError(err instanceof ApiError ? err.message : "Не удалось поменять тейк");
    } finally {
      setChangingPreset(null);
    }
  }

  async function handleClosePartial() {
    setConfirmingAction(null);
    setCloseError(null);
    setIsClosingPartial(true);
    try {
      const { trade: updated, warnings } = await closePartialRequest(trade.id);
      onUpdated({ ...trade, ...updated });
      setPartialTpWarning(warnings.length > 0 ? warnings.join(" · ") : null);
    } catch (err) {
      setCloseError(err instanceof ApiError ? err.message : "Не удалось закрыть 70%");
    } finally {
      setIsClosingPartial(false);
    }
  }

  async function handleClose() {
    setConfirmingAction(null);
    setCloseError(null);
    setIsClosing(true);
    try {
      await closeTradeRequest(trade.id);
      onClosed();
    } catch (err) {
      setCloseError(err instanceof ApiError ? err.message : "Не удалось закрыть сделку");
    } finally {
      setIsClosing(false);
    }
  }

  return (
    <div className="mx-4 flex flex-col gap-4 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-medium text-ink">{displayName}</h2>
          <span className={`text-sm font-semibold ${pnlColorClass}`}>{formatSignedUsd(unrealizedProfit)}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className={
              trade.side === "long"
                ? "rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700"
                : "rounded-full bg-red-50 px-3 py-1 text-xs font-medium text-red-700"
            }
          >
            {trade.side === "long" ? "Лонг" : "Шорт"}
          </span>
          <span className="text-xs text-slate-400">{trade.leverage}x</span>
        </div>
      </div>

      {!slConfirmed && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">
          SL не подтверждён биржей — проверьте позицию на BingX вручную.
        </p>
      )}

      {/* Сервер уже запустил досверку с биржей (см. api/dashboard.ts) — обычно карточка
          сама обновится закрытой сделкой в течение ~15–30 секунд. Кнопка ниже остаётся
          аварийным путём, если сверка не смогла достучаться до BingX. */}
      {trade.positionFlat && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
          Позиция уже закрылась на бирже (SL/TP). Сверяем с BingX и фиксируем результат
          автоматически — обычно до полуминуты. Если карточка не обновилась, нажмите
          «Закрыть сделку».
        </p>
      )}

      {partialTpWarning && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">{partialTpWarning}</p>
      )}

      <dl className="grid grid-cols-2 gap-y-2 text-sm">
        <Row label="Вход" value={formatPrice(trade.entryPrice)} />
        <Row label="Текущая цена" value={livePrice !== undefined ? formatPrice(livePrice) : "—"} />
        <Row label="Маржа" value={marginUsd !== null ? `${formatPrice(marginUsd, 2)} USDT` : "—"} />
        <Row
          label="TP"
          value={trade.tpPrice ? `${formatPrice(trade.tpPrice)} / ${formatSignedUsd(potentialProfitAtTp)}` : "не задан"}
        />
        <Row label="Ликвидация" value={formatPrice(trade.liquidationPrice)} />
        <Row
          label="SL"
          value={trade.slPrice ? `${formatPrice(trade.slPrice)} / ${formatSignedUsd(potentialLossAtSl)}` : "—"}
        />
        <Row label="Сумма риска" value={trade.riskUsd ? `${formatPrice(trade.riskUsd, 2)} USDT` : "—"} />
        <Row label="Риск/прибыль" value={riskRewardLabel} />
      </dl>

      {trade.partialTpPrice && (
        <div className="flex items-start justify-between gap-3 rounded-lg bg-surface px-3 py-2 text-xs">
          <div className="min-w-0 flex flex-col gap-0.5">
            <span className="text-ink">
              Частичная фиксация {formatPrice(trade.partialTpPrice)} · 70%
            </span>
            {potentialProfitAtPartial !== null && (
              <span className="tabular-nums text-slate-600">{formatSignedUsd(potentialProfitAtPartial)}</span>
            )}
          </div>
          <span
            className={`shrink-0 pt-0.5 ${trade.partialTpFilledAt ? "text-emerald-700" : "text-slate-500"}`}
          >
            {trade.partialTpFilledAt ? `по ${formatPrice(trade.partialTpFillPrice)}` : "ожидает"}
          </span>
        </div>
      )}

      {!trade.tpPrice && (
        <TakeProfitForm
          trade={trade}
          maxTpRatio={maxTpRatio}
          onUpdated={onUpdated}
          onWarning={setPartialTpWarning}
        />
      )}

      {/* Смена цели одной строкой: слева текущая, справа — кнопки на остальные. Это
          компактнее «Редактировать» с выпадающим списком (просьба пользователя от
          08.12.2026 допускала оба варианта) и короче на один тап. */}
      {showTpPresets && tpPresetOptions.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-t border-line pt-3 text-xs">
          <span className="text-slate-500">
            Тейк{currentRatio !== null ? ` ${trimTrailingZeros(currentRatio, 1)}R` : ""}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-slate-400">поменять на</span>
            {tpPresetOptions.map((preset) => {
              const ratio = parseRRRatio(preset);
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={changingPreset !== null || isClosing || isClosingPartial}
                  onClick={() => handleChangeTpPreset(preset)}
                  className="rounded-full border border-line px-2.5 py-1 font-medium text-accent disabled:opacity-50"
                >
                  {changingPreset === preset
                    ? "…"
                    : `${ratio !== null ? trimTrailingZeros(ratio, 1) : preset}R`}
                </button>
              );
            })}
          </span>
        </div>
      )}

      {/* Закрытия — кликабельный текст, не крупные кнопки (просьба пользователя от
          22.11.2026): случайный тап по большой кнопке на боевом счёте страшнее, чем
          лишний взгляд в поисках строки. Тап заменяет строку вопросом «Вы уверены?». */}
      {showClosePartialButton &&
        (confirmingAction === "partial" ? (
          <p className="py-1 text-center text-sm text-slate-600">
            Вы уверены?{" "}
            <button
              type="button"
              onClick={handleClosePartial}
              className="font-medium text-accent underline underline-offset-2"
            >
              да
            </button>
            <span className="text-slate-400"> / </span>
            <button
              type="button"
              onClick={() => setConfirmingAction(null)}
              className="font-medium text-slate-500 underline underline-offset-2"
            >
              нет
            </button>
          </p>
        ) : (
          <button
            type="button"
            disabled={isClosingPartial || isClosing}
            onClick={() => setConfirmingAction("partial")}
            className="py-1 text-center text-sm font-medium text-accent underline-offset-2 hover:underline disabled:opacity-50"
          >
            {isClosingPartial ? "Закрываю 70%…" : "Закрыть 70% по рынку и стоп на Б/У"}
          </button>
        ))}
      {showCloseButton &&
        (confirmingAction === "close" ? (
          <p className="py-1 text-center text-sm text-slate-600">
            Вы уверены?{" "}
            <button
              type="button"
              onClick={handleClose}
              className="font-medium text-red-600 underline underline-offset-2"
            >
              да
            </button>
            <span className="text-slate-400"> / </span>
            <button
              type="button"
              onClick={() => setConfirmingAction(null)}
              className="font-medium text-slate-500 underline underline-offset-2"
            >
              нет
            </button>
          </p>
        ) : (
          <button
            type="button"
            disabled={isClosing || isClosingPartial}
            onClick={() => setConfirmingAction("close")}
            className="py-1 text-center text-sm font-medium text-red-600 underline-offset-2 hover:underline disabled:opacity-50"
          >
            {isClosing ? "Закрываю…" : "Закрыть сделку"}
          </button>
        ))}
      {closeError && <p className="text-center text-xs text-red-600">{closeError}</p>}
    </div>
  );
}

function Row({ label, value, full }: { label: string; value: string; full?: boolean }) {
  return (
    <div className={`flex flex-col ${full ? "col-span-2" : ""}`}>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}

const inputClass =
  "rounded-xl border border-line bg-surface px-4 py-3 text-center text-ink outline-none focus:border-accent";

function TakeProfitForm({
  trade,
  maxTpRatio,
  onUpdated,
  onWarning,
}: {
  trade: ActiveTradeView;
  maxTpRatio: number | null;
  onUpdated: (trade: ActiveTradeView) => void;
  onWarning: (message: string | null) => void;
}) {
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
  const [tpPrice, setTpPrice] = useState("");
  const [selectedPartialPreset, setSelectedPartialPreset] = useState<string | null>(null);
  const [partialTpPrice, setPartialTpPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const entry = Number(trade.entryPrice);
  const sl = Number(trade.slPrice);

  /** Эффективный R/R основного TP: из пресета или из введённой цены. */
  const effectiveRatio = (() => {
    if (selectedPreset) return parseRRRatio(selectedPreset);
    const tp = Number(tpPrice);
    if (!Number.isFinite(tp) || !Number.isFinite(entry) || !Number.isFinite(sl)) return null;
    const risk = Math.abs(entry - sl);
    if (!(risk > 0)) return null;
    return Math.abs(tp - entry) / risk;
  })();

  /**
   * Правило #11: после стопа дальние цели недоступны — пресеты дальше 1/2 не показываем,
   * а введённую вручную цену проверяем тем же порогом, что и сервер (risk/limits.ts).
   */
  const availableRrPresets = RR_PRESETS.filter((preset) => {
    if (maxTpRatio === null) return true;
    const ratio = parseRRRatio(preset);
    return ratio === null || ratio <= maxTpRatio + RR_LIMIT_TOLERANCE;
  });
  const exceedsMaxTpRatio =
    maxTpRatio !== null && effectiveRatio !== null && effectiveRatio > maxTpRatio + RR_LIMIT_TOLERANCE;

  const partialTpRequired = effectiveRatio !== null && effectiveRatio >= PARTIAL_TP_REQUIRED_MIN_RATIO;
  const partialTpFilled = partialTpPrice.trim() !== "" && Number.isFinite(Number(partialTpPrice));

  const partialRatio = (() => {
    if (!partialTpFilled) return null;
    if (selectedPartialPreset) return parseRRRatio(selectedPartialPreset);
    if (!Number.isFinite(entry) || !Number.isFinite(sl)) return null;
    const risk = Math.abs(entry - sl);
    if (!(risk > 0)) return null;
    return Math.abs(Number(partialTpPrice) - entry) / risk;
  })();

  const partialExceedsMax =
    partialRatio !== null && partialRatio > PARTIAL_TP_MAX_RATIO;
  // Пресеты частичной фиксации, которые ещё строго раньше основного TP.
  const availablePartialPresets = PARTIAL_TP_PRESETS.filter((preset) => {
    const ratio = parseRRRatio(preset);
    if (ratio === null) return false;
    if (effectiveRatio === null) return true;
    return ratio < effectiveRatio;
  });

  const canSave =
    Boolean(selectedPreset || tpPrice) &&
    (!partialTpRequired || partialTpFilled) &&
    !partialExceedsMax &&
    !exceedsMaxTpRatio &&
    !isSubmitting;

  function pickPreset(preset: string) {
    const ratio = parseRRRatio(preset);
    setSelectedPreset(preset);
    if (ratio !== null && Number.isFinite(entry) && Number.isFinite(sl)) {
      setTpPrice(formatComputedPrice(computeTakeProfitPrice(entry, sl, trade.side, ratio)));
    } else {
      setTpPrice("");
    }
    // Если выбранный partial-пресет стал недоступен (например, TP сменили на 1/2) — сбросим.
    const partialRatioSelected = selectedPartialPreset ? parseRRRatio(selectedPartialPreset) : null;
    if (partialRatioSelected !== null && ratio !== null && partialRatioSelected >= ratio) {
      setSelectedPartialPreset(null);
      setPartialTpPrice("");
    }
  }

  function editTpPrice(value: string) {
    setTpPrice(value);
    setSelectedPreset(null);
  }

  function pickPartialPreset(preset: string) {
    const ratio = parseRRRatio(preset);
    setSelectedPartialPreset(preset);
    if (ratio !== null && Number.isFinite(entry) && Number.isFinite(sl)) {
      setPartialTpPrice(formatComputedPrice(computeTakeProfitPrice(entry, sl, trade.side, ratio)));
    } else {
      setPartialTpPrice("");
    }
  }

  function editPartialTpPrice(value: string) {
    setPartialTpPrice(value);
    setSelectedPartialPreset(null);
  }

  async function handleSave() {
    if (!canSave) return;
    if (partialTpRequired && !partialTpFilled) {
      setError("При R/R 1/5 и выше укажите цену частичной фиксации");
      return;
    }
    if (partialExceedsMax) {
      setError("Частичная фиксация не должна быть дальше R/R 1/3");
      return;
    }
    setError(null);
    onWarning(null);
    setIsSubmitting(true);
    try {
      // Если пресет всё ещё выбран (поле цены не трогали после клика по нему) — отправляем
      // rrPreset, сервер сам точно пересчитает цену от актуальных entry/SL. Если пользователь
      // подправил значение вручную — отправляем именно его как обычный tpPrice.
      const input = selectedPreset ? { rrPreset: selectedPreset } : { tpPrice: Number(tpPrice) };
      const parsedPartial = partialTpPrice ? Number(partialTpPrice) : undefined;
      const { trade: updated, partialTpWarning } = await setTakeProfitRequest(trade.id, {
        ...input,
        ...(parsedPartial !== undefined ? { partialTpPrice: parsedPartial } : {}),
      });
      onUpdated({ ...trade, ...updated });
      onWarning(partialTpWarning ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось выставить TP");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-2.5 border-t border-line pt-3">
      <p className="text-sm font-medium text-ink">Шаг 2 — тейк-профит</p>

      {maxTpRatio !== null && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
          Предыдущая сделка закрылась по стопу — цель не дальше R/R 1/{maxTpRatio}
        </p>
      )}

      <div className="flex flex-wrap gap-1.5">
        {availableRrPresets.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={isSubmitting}
            onClick={() => pickPreset(preset)}
            className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-50 ${
              selectedPreset === preset
                ? "border-accent bg-accent/10 text-accent"
                : "border-line text-slate-600"
            }`}
          >
            {preset}
          </button>
        ))}
      </div>

      <input
        type="number"
        inputMode="decimal"
        placeholder="Цена TP (или выберите R/R выше)"
        value={tpPrice}
        onChange={(event) => editTpPrice(event.target.value)}
        className={`${inputClass}${exceedsMaxTpRatio ? " border-red-400 focus:border-red-500" : ""}`}
      />
      {exceedsMaxTpRatio && (
        <p className="text-xs text-red-600">
          Эта цена дальше R/R 1/{maxTpRatio} — после стопа такая цель недоступна
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-xs text-slate-500">
            Частичная фиксация 70%
            {partialTpRequired ? " · обязательно при 1/5+" : " · необязательно"}
          </p>
          <span className="text-[10px] text-slate-400">не дальше 1/3</span>
        </div>

        {availablePartialPresets.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {availablePartialPresets.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isSubmitting}
                onClick={() => pickPartialPreset(preset)}
                className={`rounded-full border px-2.5 py-1 text-xs disabled:opacity-50 ${
                  selectedPartialPreset === preset
                    ? "border-accent bg-accent/10 text-accent"
                    : "border-line text-slate-600"
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
        )}

        <input
          type="number"
          inputMode="decimal"
          placeholder={
            partialTpRequired
              ? "Цена частичной фиксации (или пресет выше)"
              : "Цена частичной фиксации (необязательно)"
          }
          value={partialTpPrice}
          onChange={(event) => editPartialTpPrice(event.target.value)}
          className={`${inputClass}${
            (partialTpRequired && !partialTpFilled) || partialExceedsMax
              ? " border-red-400 focus:border-red-500"
              : ""
          }`}
        />
        {partialTpRequired && !partialTpFilled && (
          <p className="text-xs text-red-600">При R/R 1/5 и выше укажите уровень частичной фиксации</p>
        )}
        {partialExceedsMax && (
          <p className="text-xs text-red-600">Частичная фиксация не должна быть дальше R/R 1/3</p>
        )}
      </div>

      <button
        type="button"
        disabled={!canSave}
        onClick={handleSave}
        className="rounded-xl bg-accent py-3 text-sm font-medium text-white disabled:opacity-50"
      >
        {isSubmitting ? "Сохраняю…" : "Сохранить TP"}
      </button>

      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
