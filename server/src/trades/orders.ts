import {
  BingXApiError,
  cancelOrder,
  getOpenOrders,
  placeOrder,
  type BingXCredentials,
  type BingXOpenOrder,
  type OrderSide,
} from "../bingx/client.js";
import { sameOrderId } from "../bingx/orderId.js";

/**
 * Общая ордерная механика, вынесенная из trades/service.ts, чтобы модули, которые
 * двигают стопы по событиям (trailingSlWatcher), не импортировали service целиком —
 * service сам импортирует их, и получился бы цикл.
 */

/**
 * Текст отказа BingX для пользователя: что делали + что ответила биржа + её код.
 *
 * Раньше возвращался голый `error.message` — пользователь видел «Insufficient margin»
 * без шага, на котором это случилось, а код отказа не попадал ни в экран, ни в лог.
 * Теперь сообщение самодостаточно: по нему видно и место, и причину (04.11.2026).
 */
export function bingxMessage(error: unknown, fallback: string): string {
  if (error instanceof BingXApiError) {
    // code -1 — ответ не распарсился как JSON (текст уже содержит HTTP-статус).
    const code = error.code > 0 ? ` (код BingX ${error.code})` : "";
    return `${fallback}: ${error.message}${code}`;
  }
  if (error instanceof Error && error.message) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

/**
 * Полная причина отказа — в лог сервера. Клиенту уходит только текст сообщения,
 * а сетевые сбои (таймаут, обрыв) до разбора ответа вообще не логируются клиентом
 * BingX, поэтому каждый шаг открытия/закрытия сделки пишет причину сам.
 */
export function logBingxFailure(step: string, error: unknown): void {
  const detail =
    error instanceof BingXApiError
      ? `code ${error.code}: ${error.message}`
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
  console.error(`[trades] ${step} — отказ BingX: ${detail}`);
}

/**
 * Свой ордер среди открытых для id, сохранённого округлённым (до 09.12.2026). Совпадение
 * по sameOrderId, но с ДРУГОЙ строкой: точно тот же id уже не нашёлся на бирже, и
 * повторять с ним отмену бессмысленно.
 */
export function findOpenOrderForStoredId(
  open: BingXOpenOrder[],
  storedId: string | number,
): BingXOpenOrder | undefined {
  return open.find(
    (order) => sameOrderId(storedId, order.orderId) && String(order.orderId) !== String(storedId),
  );
}

/**
 * Отмена ордера по id, сохранённому в сделке, — с запасным путём для старых записей.
 *
 * До 09.12.2026 id ордеров разбирались обычным JSON.parse и сохранялись округлёнными
 * (bingx/json.ts): биржа по такому id ордера не находит, и отмена молча не срабатывала —
 * старый тейк оставался висеть, новый не вставал (кнопка «поменять тейк на 2R» отвечала
 * 502). Если прямая отмена не прошла, ищем свой ордер среди открытых по тому же правилу
 * сравнения (sameOrderId) и отменяем по его точному id.
 */
export async function cancelOrderByStoredId(
  credentials: BingXCredentials,
  symbol: string,
  storedId: string | number,
): Promise<void> {
  try {
    await cancelOrder(credentials, symbol, storedId);
    return;
  } catch (error) {
    const open = await getOpenOrders(credentials, symbol).catch(() => [] as BingXOpenOrder[]);
    const match = findOpenOrderForStoredId(open, storedId);
    if (!match) throw error;
    await cancelOrder(credentials, symbol, match.orderId);
    console.warn(
      `[trades] ордер ${String(storedId)} отменён по точному id ${String(match.orderId)} (запись до 09.12.2026)`,
    );
  }
}

type ExitType = "STOP_MARKET" | "STOP" | "LIMIT";

export function exitOrderPrices(type: ExitType, price: number) {
  if (type === "STOP") return { price, stopPrice: price };
  return type === "LIMIT" ? { price } : { stopPrice: price };
}

export type ReplaceConditionalOrderResult =
  | { ok: true; orderId: string | number }
  | { ok: false; message: string; restoredOrderId: string | number | null };

/**
 * Заменяет закрывающий ордер (условный стоп или лимитный тейк) на бирже: отменяет
 * старый, ставит новый и, если новый выставить не удалось, ВОЗВРАЩАЕТ СТАРЫЙ на место.
 *
 * Без отката позиция оставалась бы вообще без стопа или без тейка: старый ордер уже
 * отменён, новый не встал, а в БД по-прежнему лежит id мёртвого ордера — по нему потом
 * не определится и причина закрытия. Восстановленный ордер получает новый id, поэтому
 * вызывающая сторона обязана сохранить `restoredOrderId` в bingxOrderIds.
 */
export async function replaceConditionalOrder(
  credentials: BingXCredentials,
  input: {
    symbol: string;
    exitSide: OrderSide;
    type: ExitType;
    /** Старые сделки без slType начинались с рыночного стопа. */
    oldStopType?: "STOP_MARKET" | "STOP";
    oldOrderId: string | number | undefined;
    /** Цена старого ордера — нужна, чтобы вернуть его при сбое. null — восстанавливать нечего. */
    oldStopPrice: number | null;
    newStopPrice: number;
    quantity: number;
    failureMessage: string;
  },
): Promise<ReplaceConditionalOrderResult> {
  if (input.oldOrderId !== undefined) {
    try {
      await cancelOrderByStoredId(credentials, input.symbol, input.oldOrderId);
    } catch (error) {
      // После срабатывания STOP его лимитная заявка ещё может ждать исполнения.
      if (input.type === "STOP" || input.oldStopType === "STOP") {
        return { ok: false, message: bingxMessage(error, "Не подтверждена отмена прежнего SL"), restoredOrderId: null };
      }
      console.warn(
        `[trades] не удалось отменить старый ${input.type}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  const place = (price: number, type: ExitType) =>
    placeOrder(credentials, {
      symbol: input.symbol,
      side: input.exitSide,
      type,
      ...exitOrderPrices(type, price),
      quantity: input.quantity,
      reduceOnly: true,
    });

  const previous = input.type === "LIMIT" ? "LIMIT" : input.oldStopType ?? "STOP_MARKET";
  try {
    const order = await place(input.newStopPrice, input.type);
    return { ok: true, orderId: order.orderId };
  } catch (error) {
    const message = bingxMessage(error, input.failureMessage);
    console.error(`[trades] ${input.type} не выставлен:`, message);

    if (input.oldStopPrice === null || !(input.oldStopPrice > 0)) {
      return { ok: false, message, restoredOrderId: null };
    }
    try {
      const restored = await place(input.oldStopPrice, previous);
      console.warn(`[trades] вернул прежний ${previous} на ${input.oldStopPrice}`);
      return { ok: false, message, restoredOrderId: restored.orderId };
    } catch (restoreError) {
      console.error(
        `[trades] прежний ${previous} восстановить не удалось:`,
        restoreError instanceof Error ? restoreError.message : restoreError,
      );
      return { ok: false, message, restoredOrderId: null };
    }
  }
}
