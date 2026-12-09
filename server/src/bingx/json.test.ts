import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBingxJson, quoteLargeIntegers } from "./json.js";
import { orderIdLookupKeys, sameOrderId } from "./orderId.js";
import { findOpenOrderForStoredId } from "../trades/orders.js";

test("parseBingxJson: 19-значный id ордера приходит точной строкой", () => {
  // Обычный JSON.parse округлил бы его до 2077751560515465200 — чужого ордера.
  const parsed = parseBingxJson<{ data: { order: { orderId: string } } }>(
    '{"code":0,"data":{"order":{"orderId":2077751560515465193,"symbol":"TIA-USDT"}}}',
  );
  assert.equal(parsed.data.order.orderId, "2077751560515465193");
});

test("parseBingxJson: цены, объёмы, время и коды остаются числами", () => {
  const parsed = parseBingxJson<Record<string, unknown>>(
    '{"code":0,"price":0.2461,"qty":50000,"time":1796812916678,"neg":-3,"exp":1e-7}',
  );
  assert.deepEqual(parsed, {
    code: 0,
    price: 0.2461,
    qty: 50000,
    time: 1796812916678,
    neg: -3,
    exp: 1e-7,
  });
});

test("parseBingxJson: числа внутри строк не трогаются, массивы и экранирование — тоже", () => {
  const parsed = parseBingxJson<{ msg: string; ids: string[]; note: string }>(
    '{"msg":"order 2077751560515465193 not exist","ids":[2077751560515465193,2077762124407598977],"note":"кавычка \\" и 1234567890123456789"}',
  );
  assert.equal(parsed.msg, "order 2077751560515465193 not exist");
  assert.deepEqual(parsed.ids, ["2077751560515465193", "2077762124407598977"]);
  assert.equal(parsed.note, 'кавычка " и 1234567890123456789');
});

test("quoteLargeIntegers: короткие целые и дроби не меняются", () => {
  assert.equal(quoteLargeIntegers('{"a":123456789012345}'), '{"a":123456789012345}');
  assert.equal(quoteLargeIntegers('{"a":1234567890123456.5}'), '{"a":1234567890123456.5}');
  assert.equal(quoteLargeIntegers('{"a":-1234567890123456789}'), '{"a":"-1234567890123456789"}');
});

test("sameOrderId: новые строки сравниваются точно", () => {
  assert.equal(sameOrderId("2077751560515465193", "2077751560515465193"), true);
  // Два разных ордера, которые double склеил бы в одно число, теперь различимы.
  assert.equal(sameOrderId("2077751560515465193", "2077751560515465199"), false);
});

test("sameOrderId: старое искажённое число находит свою точную строку", () => {
  // Так лежат id у сделок, сохранённых до 09.12.2026.
  const storedBeforeFix = JSON.parse('{"sl":2077751560515465193}').sl as number;
  assert.equal(sameOrderId(storedBeforeFix, "2077751560515465193"), true);
  assert.equal(sameOrderId("2077751560515465193", storedBeforeFix), true);
  assert.equal(sameOrderId(storedBeforeFix, storedBeforeFix), true);
});

test("sameOrderId: пустые и чужие типы не совпадают", () => {
  assert.equal(sameOrderId(undefined, "1"), false);
  assert.equal(sameOrderId(null, null), false);
  assert.equal(sameOrderId({}, "1"), false);
  assert.equal(sameOrderId("12", 12), true);
  assert.equal(sameOrderId("12", 13), false);
});

test("orderIdLookupKeys: точный id даёт и свою старую, округлённую форму", () => {
  assert.deepEqual(orderIdLookupKeys("2077751560515465193"), [
    "2077751560515465193",
    "2077751560515465200",
  ]);
  // Короткие id и не-числа — одной формой.
  assert.deepEqual(orderIdLookupKeys("12345"), ["12345"]);
  assert.deepEqual(orderIdLookupKeys("entry"), ["entry"]);
  assert.deepEqual(orderIdLookupKeys(undefined), []);
});

test("findOpenOrderForStoredId: округлённый id находит свой открытый ордер", () => {
  const storedBeforeFix = JSON.parse('{"tp":2077751560515465193}').tp as number;
  const open = [
    { orderId: "2077700000000000001", symbol: "TIA-USDT", side: "SELL", type: "STOP_MARKET" },
    { orderId: "2077751560515465193", symbol: "TIA-USDT", side: "SELL", type: "LIMIT" },
  ];
  assert.equal(findOpenOrderForStoredId(open, storedBeforeFix)?.orderId, "2077751560515465193");
  // Новые точные id совпадают со своей строкой — запасной путь им не нужен.
  assert.equal(findOpenOrderForStoredId(open, "2077751560515465193"), undefined);
  assert.equal(findOpenOrderForStoredId(open, "1"), undefined);
});
