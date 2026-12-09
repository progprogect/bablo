import { createHmac } from "node:crypto";
import { parseBingxJson } from "./json.js";

/**
 * HTTP-статус ответа приложению, когда отказала БИРЖА (424 Failed Dependency).
 *
 * Не 502: домен идёт через Cloudflare, а тот заменяет тело любого ответа 502/504 своей
 * страницей ошибки — и текст причины от BingX до экрана не доходил, пользователь видел
 * только «Запрос не выполнен (ошибка 502)». Так было и с отказом при открытии TIA
 * 04.11.2026, и с кнопкой «поменять тейк» 09.12.2026. 4xx Cloudflare пропускает как есть.
 */
export const EXCHANGE_ERROR_STATUS = 424;

const BASE_URL = "https://open-api.bingx.com";
const REQUEST_TIMEOUT_MS = 10_000;

export type BingXCredentials = {
  apiKey: string;
  secretKey: string;
};

export class BingXApiError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "BingXApiError";
  }
}

type BingXEnvelope<T> = {
  code: number;
  msg: string;
  data: T;
};

/**
 * Подпись BingX: HMAC-SHA256 по канонической строке параметров (сортировка ключей
 * по алфавиту, "key=value" через "&", включая timestamp в мс). Один и тот же
 * porядок используется и для подписи, и для самого запроса.
 */
function buildSignedQuery(params: Record<string, string | number>, secretKey: string): string {
  const withTimestamp: Record<string, string | number> = { ...params, timestamp: Date.now() };
  const canonical = Object.keys(withTimestamp)
    .sort()
    .map((key) => `${key}=${withTimestamp[key]}`)
    .join("&");
  const signature = createHmac("sha256", secretKey).update(canonical).digest("hex");
  return `${canonical}&signature=${signature}`;
}

/**
 * Разбор ответа BingX. Биржа отвечает JSON далеко не всегда: при блокировке по IP,
 * перегрузке или сбое её фронтового прокси приходит HTML или пустое тело, и наружу
 * улетал SyntaxError «Unexpected token <», по которому ничего не понять.
 *
 * И не-JSON, и ненулевой `code` пишутся в лог вместе с путём: наружу уходит только
 * текст сообщения, а без кода и эндпоинта причина отказа не восстанавливается.
 * Найдено 04.11.2026 — сделка по TIA упала с 502, и в логах не осталось ничего.
 */
async function readEnvelope<T>(response: Response, label: string): Promise<T> {
  const raw = await response.text();
  let json: BingXEnvelope<T>;
  try {
    // Не JSON.parse: 19-значные id ордеров теряли младшие разряды (bingx/json.ts).
    json = parseBingxJson<BingXEnvelope<T>>(raw);
  } catch {
    const snippet = raw.trim().slice(0, 200) || "пустой ответ";
    console.error(`[bingx] ${label} → HTTP ${response.status}, ответ не JSON: ${snippet}`);
    throw new BingXApiError(-1, `HTTP ${response.status}, ответ не JSON: ${snippet}`);
  }

  if (json.code !== 0) {
    console.error(`[bingx] ${label} → code ${json.code}: ${json.msg || "без текста"}`);
    throw new BingXApiError(json.code, json.msg || "BingX API error");
  }

  return json.data;
}

async function bingxRequest<T>(
  credentials: BingXCredentials,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  params: Record<string, string | number> = {},
): Promise<T> {
  const signedQuery = buildSignedQuery(params, credentials.secretKey);
  const bodyMethod = method === "POST" || method === "PUT";
  const url = bodyMethod ? `${BASE_URL}${path}` : `${BASE_URL}${path}?${signedQuery}`;

  const response = await fetch(url, {
    method,
    headers: {
      "X-BX-APIKEY": credentials.apiKey,
      ...(bodyMethod ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: bodyMethod ? signedQuery : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  return readEnvelope<T>(response, `${method} ${path}`);
}

export type BingXBalance = {
  asset: string;
  balance: string;
  equity: string;
  availableMargin: string;
  unrealizedProfit: string;
};

/** v2 оборачивает в `{ balance }`, v3 отдаёт массив записей по активам. */
type BingXBalanceResponseV2 = {
  balance: BingXBalance;
};

type BingXBalanceRow = BingXBalance & { userId?: string };

function pickUsdtBalance(rows: BingXBalanceRow[]): BingXBalance {
  const usdt = rows.find((row) => row.asset === "USDT") ?? rows[0];
  if (!usdt) {
    throw new BingXApiError(-1, "BingX не вернул баланс фьючерсного счёта");
  }
  return {
    asset: usdt.asset,
    balance: usdt.balance,
    equity: usdt.equity,
    availableMargin: usdt.availableMargin,
    unrealizedProfit: usdt.unrealizedProfit,
  };
}

/** Нормализует ответ swap balance (v2/v3) в одну USDT-запись. */
export function normalizeSwapBalanceResponse(data: BingXBalanceResponseV2 | BingXBalanceRow[]): BingXBalance {
  if (Array.isArray(data)) {
    return pickUsdtBalance(data);
  }
  if (data.balance) {
    return data.balance;
  }
  throw new BingXApiError(-1, "BingX вернул неожиданный формат баланса");
}

/** Баланс USDT-M Perpetual аккаунта. Используется для проверки ключей и на дашборде. */
export async function getBalance(credentials: BingXCredentials): Promise<BingXBalance> {
  const data = await bingxRequest<BingXBalanceResponseV2 | BingXBalanceRow[]>(
    credentials,
    "GET",
    "/openApi/swap/v3/user/balance",
  );
  return normalizeSwapBalanceResponse(data);
}

// --- Публичные рыночные данные (без подписи) ---

type BingXPriceResponse = {
  symbol: string;
  price: string;
};

/** Последняя цена символа. Публичный эндпоинт, ключи BingX не требуются. */
export async function getLatestPrice(symbol: string): Promise<number> {
  const url = `${BASE_URL}/openApi/swap/v2/quote/price?symbol=${encodeURIComponent(symbol)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = await readEnvelope<BingXPriceResponse>(response, "GET /swap/v2/quote/price");
  return Number(data.price);
}

export type BingXKline = {
  /** Время открытия свечи, ms. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

type BingXKlineRaw = {
  time?: number | string;
  open?: number | string;
  high?: number | string;
  low?: number | string;
  close?: number | string;
  volume?: number | string;
};

/**
 * Исторические свечи (журнал разбора сделок). Публичный market-data эндпоинт —
 * подпись и ключи BingX не требуются, как и у getLatestPrice. Порядок в ответе биржи
 * не гарантируем себе сами: нормализуем сортировкой по времени по возрастанию.
 * Лимит BingX — до 1440 свечей за запрос.
 */
export async function getKlines(
  symbol: string,
  interval: string,
  startTimeMs: number,
  endTimeMs: number,
  limit = 1440,
): Promise<BingXKline[]> {
  const params = new URLSearchParams({
    symbol,
    interval,
    startTime: String(Math.floor(startTimeMs)),
    endTime: String(Math.floor(endTimeMs)),
    limit: String(limit),
  });
  const url = `${BASE_URL}/openApi/swap/v3/quote/klines?${params.toString()}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = await readEnvelope<BingXKlineRaw[]>(response, "GET /swap/v3/quote/klines");
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((row) => ({
      time: Number(row.time),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume ?? 0),
    }))
    .filter(
      (candle) =>
        Number.isFinite(candle.time) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close),
    )
    .sort((a, b) => a.time - b.time);
}

export type BingXContractLimits = {
  symbol: string;
  quantityPrecision: number;
  pricePrecision: number;
  /** Минимальный объём ордера в монетах. */
  tradeMinQuantity: number;
  /** Минимальный номинал ордера в USDT. */
  tradeMinUSDT: number;
};

type BingXContractRaw = {
  symbol: string;
  quantityPrecision: number;
  pricePrecision: number;
  tradeMinQuantity: number | string;
  tradeMinUSDT: number | string;
};

const CONTRACTS_CACHE_TTL_MS = 10 * 60 * 1000;
let contractsCache: { at: number; bySymbol: Map<string, BingXContractLimits> } | null = null;

async function fetchContracts(): Promise<Map<string, BingXContractLimits>> {
  const url = `${BASE_URL}/openApi/swap/v2/quote/contracts`;
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const data = await readEnvelope<BingXContractRaw[]>(response, "GET /swap/v2/quote/contracts");
  const map = new Map<string, BingXContractLimits>();
  for (const c of data) {
    map.set(c.symbol, {
      symbol: c.symbol,
      quantityPrecision: c.quantityPrecision,
      pricePrecision: c.pricePrecision,
      tradeMinQuantity: Number(c.tradeMinQuantity),
      tradeMinUSDT: Number(c.tradeMinUSDT),
    });
  }
  return map;
}

/**
 * Лимиты контракта (мин. объём/номинал ордера, точность) — публичные и почти неизменные
 * данные, поэтому кешируются на 10 минут вместо запроса на каждый рендер формы. Это ленивое
 * обновление по TTL при обращении, а не циклический поллинг.
 */
export async function getContractLimits(symbol: string): Promise<BingXContractLimits | null> {
  if (!contractsCache || Date.now() - contractsCache.at > CONTRACTS_CACHE_TTL_MS) {
    contractsCache = { at: Date.now(), bySymbol: await fetchContracts() };
  }
  return contractsCache.bySymbol.get(symbol) ?? null;
}

// --- Настройка торговли по символу ---

type PositionModeResponse = { dualSidePosition: boolean };

/** Проверяет текущий режим позиции аккаунта (хедж/one-way). */
export async function getPositionMode(credentials: BingXCredentials): Promise<boolean> {
  const data = await bingxRequest<PositionModeResponse>(
    credentials,
    "GET",
    "/openApi/swap/v1/positionSide/dual",
  );
  return data.dualSidePosition;
}

/**
 * Переводит аккаунт в one-way режим, если он ещё не в нём. Это глобальная настройка
 * аккаунта (не per-symbol), поэтому сначала читаем текущее значение и меняем только
 * при необходимости — избегаем лишних вызовов и риска ошибки при открытых позициях.
 */
export async function ensureOneWayMode(credentials: BingXCredentials): Promise<void> {
  const isHedgeMode = await getPositionMode(credentials);
  if (isHedgeMode) {
    await bingxRequest(credentials, "POST", "/openApi/swap/v1/positionSide/dual", {
      dualSidePosition: "false",
    });
  }
}

/** Устанавливает изолированную маржу для символа. */
export async function setMarginType(credentials: BingXCredentials, symbol: string): Promise<void> {
  await bingxRequest(credentials, "POST", "/openApi/swap/v2/trade/marginType", {
    symbol,
    marginType: "ISOLATED",
  });
}

/** Устанавливает плечо для символа. В one-way режиме side всегда "BOTH". */
export async function setLeverage(
  credentials: BingXCredentials,
  symbol: string,
  leverage: number,
): Promise<void> {
  await bingxRequest(credentials, "POST", "/openApi/swap/v2/trade/leverage", {
    symbol,
    side: "BOTH",
    leverage,
  });
}

// --- Ордера ---

export type OrderSide = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT" | "STOP_MARKET" | "TAKE_PROFIT_MARKET";

export type PlaceOrderInput = {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  /** Обязателен для STOP_MARKET / TAKE_PROFIT_MARKET. */
  stopPrice?: number;
  /**
   * Обязателен для LIMIT. С 16.11.2026 тейк ставится лимиткой в стакане, а не условным
   * TAKE_PROFIT_MARKET: мейкерская комиссия вместо тейкерской и исполнение не хуже цены
   * TP. Стоп остаётся STOP_MARKET намеренно — лимитный стоп при резком движении может не
   * исполниться, и убыток перестанет быть ограничен 1R.
   */
  price?: number;
  /** true для SL/TP-ордеров, закрывающих существующую позицию. */
  reduceOnly?: boolean;
};

type BingXOrderResult = {
  orderId: number | string;
  symbol: string;
  status?: string;
  /** Средняя цена исполнения — присутствует у уже исполненных (market) ордеров. */
  avgPrice?: string;
};

type BingXOrderResponse = {
  order: BingXOrderResult;
};

/** Размещает ордер. one-way режим — positionSide всегда "BOTH". */
export async function placeOrder(
  credentials: BingXCredentials,
  input: PlaceOrderInput,
): Promise<BingXOrderResult> {
  const params: Record<string, string | number> = {
    symbol: input.symbol,
    side: input.side,
    positionSide: "BOTH",
    type: input.type,
    quantity: input.quantity,
  };
  if (input.stopPrice !== undefined) {
    params.stopPrice = input.stopPrice;
    params.workingType = "MARK_PRICE";
  }
  if (input.price !== undefined) {
    params.price = input.price;
    // GTC явно: лимитка-тейк висит в стакане до исполнения или отмены.
    params.timeInForce = "GTC";
  }
  if (input.reduceOnly) {
    params.reduceOnly = "true";
  }

  const { order } = await bingxRequest<BingXOrderResponse>(
    credentials,
    "POST",
    "/openApi/swap/v2/trade/order",
    params,
  );
  return order;
}

/**
 * Отменяет ордер (например, оставшийся SL или TP после ручного закрытия позиции).
 * Ошибки "ордер не найден / уже исполнен / уже отменён" — ожидаемы и не критичны,
 * вызывающая сторона должна их проглатывать.
 */
export async function cancelOrder(
  credentials: BingXCredentials,
  symbol: string,
  orderId: string | number,
): Promise<void> {
  await bingxRequest(credentials, "DELETE", "/openApi/swap/v2/trade/order", {
    symbol,
    orderId,
  });
}

/** Открытый ордер по символу — ровно то, что нужно для поиска «своего» ордера. */
export type BingXOpenOrder = {
  orderId: string | number;
  symbol: string;
  side: string;
  type: string;
  price?: string;
  stopPrice?: string;
  origQty?: string;
  reduceOnly?: boolean;
};

/**
 * Открытые ордера по символу. Нужны запасному пути отмены (trades/orders.ts →
 * cancelOrderByStoredId): у сделок, сохранённых до 09.12.2026, id лежит округлённым, и
 * биржа ордер по нему не находит — тогда свой ордер ищется здесь и отменяется по точному
 * id из ответа.
 */
export async function getOpenOrders(
  credentials: BingXCredentials,
  symbol: string,
): Promise<BingXOpenOrder[]> {
  const data = await bingxRequest<{ orders?: BingXOpenOrder[] } | null>(
    credentials,
    "GET",
    "/openApi/swap/v2/trade/openOrders",
    { symbol },
  );
  return data?.orders ?? [];
}

// --- Позиции ---

export type BingXPosition = {
  symbol: string;
  positionSide: string;
  positionAmt: string;
  avgPrice: string;
  liquidationPrice: string;
  leverage: string;
  unrealizedProfit: string;
};

/** Текущие открытые позиции (опционально по одному символу). */
export async function getPositions(
  credentials: BingXCredentials,
  symbol?: string,
): Promise<BingXPosition[]> {
  return bingxRequest<BingXPosition[]>(
    credentials,
    "GET",
    "/openApi/swap/v2/user/positions",
    symbol ? { symbol } : {},
  );
}

export type BingXOrderStatus = {
  orderId: number | string;
  symbol: string;
  status: string;
  avgPrice: string;
  profit?: string;
  /** Исполненный объём ордера (в монетах) — нужен, чтобы понять, весь ли объём сделки виден в истории. */
  executedQty?: string;
  /**
   * Ключевой факт про исполнение условных ордеров у BingX: когда STOP_MARKET/
   * TAKE_PROFIT_MARKET срабатывает, исходный ордер остаётся CANCELLED навсегда,
   * а BingX создаёт НОВЫЙ market-ордер с ДРУГИМ orderId, у которого triggerOrderId
   * указывает на orderId исходного условного ордера. Найдено эмпирически 16.07.2026
   * при разборе диагностики реклассификации — см. docs/ROADMAP.md.
   */
  triggerOrderId?: number | string;
};

type BingXOrderStatusResponse = {
  order: BingXOrderStatus;
};

/**
 * Детали конкретного ордера по orderId. Как и placeOrder, BingX оборачивает ответ в
 * `{ order: {...} }` — раньше это не было учтено, из-за чего `status` всегда приходил
 * `undefined` (баг найден и исправлен 16.07.2026 — см. docs/ROADMAP.md).
 *
 * ВАЖНО: для STOP_MARKET/TAKE_PROFIT_MARKET (условных/trigger) ордеров этот endpoint
 * после исполнения иногда отдаёт "order not exist" по исходному orderId — известная
 * особенность BingX (условный ордер "переоткрывается" как новый при срабатывании).
 * Для сверки, сработал ли SL/TP, используйте getOrderHistory — она надёжнее для этого
 * случая, так как сканирует список, а не делает точечный лукап по ID.
 */
export async function getOrderStatus(
  credentials: BingXCredentials,
  symbol: string,
  orderId: string | number,
): Promise<BingXOrderStatus> {
  const { order } = await bingxRequest<BingXOrderStatusResponse>(credentials, "GET", "/openApi/swap/v2/trade/order", {
    symbol,
    orderId,
  });
  return order;
}

type BingXOrderHistoryResponse = {
  orders: BingXOrderStatus[];
};

/**
 * История ордеров символа (завершённые/отменённые) за период — надёжнее getOrderStatus
 * для сверки SL/TP: BingX может не находить условный ордер по orderId после срабатывания
 * через одиночный лукап, но он присутствует в этом списке со статусом FILLED/CANCELLED.
 * Максимальный диапазон запроса — 7 дней (ограничение BingX).
 */
export async function getOrderHistory(
  credentials: BingXCredentials,
  symbol: string,
  startTime: number,
  endTime: number,
): Promise<BingXOrderStatus[]> {
  const { orders } = await bingxRequest<BingXOrderHistoryResponse>(
    credentials,
    "GET",
    "/openApi/swap/v2/trade/allOrders",
    { symbol, startTime, endTime, limit: 500 },
  );
  return orders;
}

export type BingXIncomeRecord = {
  symbol?: string;
  /** TRANSFER | REALIZED_PNL | FUNDING_FEE | TRADING_FEE | INSURANCE_CLEAR | … */
  incomeType: string;
  /** Сумма со знаком, строкой: комиссии отрицательные, funding — в обе стороны. */
  income: string;
  asset?: string;
  time: number;
};

/**
 * История начислений фьючерсного счёта (комиссии, funding, переводы, реализованный PnL) —
 * для сверки месячной статистики с фактом биржи. До 1000 записей за запрос; пагинация
 * по time — на вызывающей стороне. У BingX ограничена глубина хранения (старые месяцы
 * могут вернуться пустыми) — вызывающая сторона обязана переживать пустой ответ.
 */
export async function getIncomeHistory(
  credentials: BingXCredentials,
  params: { startTime: number; endTime: number; limit?: number },
): Promise<BingXIncomeRecord[]> {
  const data = await bingxRequest<BingXIncomeRecord[] | null>(
    credentials,
    "GET",
    "/openApi/swap/v2/user/income",
    { startTime: params.startTime, endTime: params.endTime, limit: params.limit ?? 1000 },
  );
  return Array.isArray(data) ? data : [];
}

/**
 * Запись вывода средств с биржи (wallet API). Формат полей у BingX между версиями
 * отличается, поэтому парсим лениво: берём то, что есть, и не падаем на незнакомых полях.
 */
export type BingXWithdrawRecord = {
  /** Идентификатор вывода на бирже — по нему не засчитываем один вывод дважды. */
  id: string;
  /** Запрошенная сумма вывода (без комиссии сети). */
  amount: number;
  coin: string;
  /** Время применения/подтверждения вывода, мс. */
  applyTimeMs: number | null;
  status: string | null;
};

function parseWithdrawRecord(raw: Record<string, unknown>): BingXWithdrawRecord | null {
  const amount = Number(raw.amount ?? raw.quantity ?? raw.value);
  if (!Number.isFinite(amount)) return null;
  const rawTime = raw.applyTime ?? raw.applyTimeStamp ?? raw.insertTime ?? raw.timestamp ?? raw.time;
  const timeMs =
    typeof rawTime === "number"
      ? rawTime
      : typeof rawTime === "string" && rawTime.trim() !== ""
        ? Number.isFinite(Number(rawTime))
          ? Number(rawTime)
          : Date.parse(rawTime)
        : NaN;
  return {
    id: String(raw.id ?? raw.withdrawOrderId ?? raw.txId ?? raw.transactionId ?? ""),
    amount,
    coin: String(raw.coin ?? raw.asset ?? raw.currency ?? "USDT"),
    applyTimeMs: Number.isFinite(timeMs) ? Number(timeMs) : null,
    status: raw.status !== undefined && raw.status !== null ? String(raw.status) : null,
  };
}

/**
 * История выводов средств с биржи (на карту/кошелёк) — нужна правилу вывода прибыли по
 * уровням (docs/RISK_ENGINE.md). Эндпоинт относится к КОШЕЛЬКУ, а не к фьючерсам: ключу
 * нужны права на чтение кошелька. Если их нет, BingX ответит ошибкой прав — вызывающая
 * сторона обязана это пережить и оставить ручное подтверждение вывода.
 */
export async function getWithdrawHistory(
  credentials: BingXCredentials,
  params: { startTime?: number; limit?: number } = {},
): Promise<BingXWithdrawRecord[]> {
  const data = await bingxRequest<unknown>(credentials, "GET", "/openApi/api/v3/capital/withdraw/history", {
    ...(params.startTime !== undefined ? { startTime: params.startTime } : {}),
    limit: params.limit ?? 100,
  });
  const rows = Array.isArray(data)
    ? data
    : Array.isArray((data as { data?: unknown[] } | null)?.data)
      ? ((data as { data: unknown[] }).data)
      : [];
  return rows
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map(parseWithdrawRecord)
    .filter((row): row is BingXWithdrawRecord => row !== null);
}

// --- Listen Key (для приватного WS account stream) ---

/**
 * Ответ на управление listenKey у BingX непоследователен в разных версиях API:
 * иногда `{ listenKey }` напрямую, иногда обёрнуто в стандартный `{ code, msg, data }`.
 * Поэтому здесь — свой минимальный запрос без строгого парсинга envelope, а не bingxRequest.
 */
async function listenKeyRequest(
  credentials: BingXCredentials,
  method: "POST" | "PUT" | "DELETE",
  listenKey?: string,
): Promise<{ listenKey?: string }> {
  const params: Record<string, string | number> = listenKey ? { listenKey } : {};
  const signedQuery = buildSignedQuery(params, credentials.secretKey);
  const bodyMethod = method === "POST" || method === "PUT";
  const url = bodyMethod
    ? `${BASE_URL}/openApi/user/auth/userDataStream`
    : `${BASE_URL}/openApi/user/auth/userDataStream?${signedQuery}`;

  const response = await fetch(url, {
    method,
    headers: {
      "X-BX-APIKEY": credentials.apiKey,
      ...(bodyMethod ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: bodyMethod ? signedQuery : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const json = (await response.json()) as {
    listenKey?: string;
    code?: number;
    msg?: string;
    data?: { listenKey?: string };
  };

  if (typeof json.code === "number" && json.code !== 0) {
    throw new BingXApiError(json.code, json.msg || "BingX API error");
  }

  return { listenKey: json.listenKey ?? json.data?.listenKey };
}

/** Создаёт listenKey для account WS (валиден 1 час). */
export async function generateListenKey(credentials: BingXCredentials): Promise<string> {
  const { listenKey } = await listenKeyRequest(credentials, "POST");
  if (!listenKey) {
    throw new BingXApiError(-1, "BingX не вернул listenKey");
  }
  return listenKey;
}

/** Продлевает listenKey до 60 минут от текущего момента. Рекомендуется каждые 30 минут. */
export async function extendListenKey(credentials: BingXCredentials, listenKey: string): Promise<void> {
  await listenKeyRequest(credentials, "PUT", listenKey);
}

/** Явно закрывает listenKey (например, при остановке сервиса). */
export async function deleteListenKey(credentials: BingXCredentials, listenKey: string): Promise<void> {
  await listenKeyRequest(credentials, "DELETE", listenKey);
}
