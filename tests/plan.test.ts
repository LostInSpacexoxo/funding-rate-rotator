import test from "node:test";
import assert from "node:assert/strict";
import { normalize, type Exchange } from "../src/model.js";
import { plan, type PlanOptions } from "../src/plan.js";

export const market = (exchange: Exchange, rate: string, contractSize = "1") =>
  normalize(exchange, "BTC", {
    symbol: "BTCUSDT",
    rate,
    hours: 8,
    mark: 100,
    index: 100,
    oi: 10,
    tick: ".1",
    step: 1,
    contractSize,
    bids: [
      [99, 1],
      [98, 20],
    ],
    asks: [
      [101, 1],
      [102, 20],
    ],
  });
export const markets = [market("binance", "0"), market("bybit", "0.008")];
export const opts: PlanOptions = {
  base: "BTC",
  from: "binance",
  side: "short",
  notional: "210",
  maxSlippageBps: 200,
  maxPaybackHours: 100,
  feeBps: 10,
};
test("short close buys and reopen sells, walking both books", () => {
  const p = plan(markets, opts);
  assert.equal(p.action, "rotate");
  if (!p.close) assert.fail();
  assert.deepEqual(
    [
      p.close.side,
      p.open.side,
      p.close.quantity,
      p.open.quantity,
      p.close.price,
      p.open.price,
    ],
    ["buy", "sell", "2", "2", "102", "98"],
  );
  assert.deepEqual(
    [
      p.close.halfSpread,
      p.close.slippage,
      p.close.fee,
      p.open.halfSpread,
      p.open.slippage,
      p.open.fee,
    ],
    ["2", "1", "0.203", "2", "1", "0.197"],
  );
  assert.deepEqual(
    [p.cost, p.aprPickupPct, p.netAprPickupPct, p.paybackHours],
    ["6.4", "876", "872.8", "32"],
  );
  for (const cap of [
    { maxPaybackHours: 31 },
    { minAprPickup: 873 },
    { maxNotional: 200 },
    { maxSlippageBps: 199 },
    { notional: 3000 },
    { notional: 1 },
    { allowSymbols: ["ETH"] },
    { allowExchanges: ["binance"] as Exchange[] },
  ]) {
    assert.equal(plan(markets, { ...opts, ...cap }).action, "skip");
  }
});
test("long, automatic source, common contract lot and passive prices", () => {
  const p = plan(
    [market("binance", "0.01", "0.2"), market("bybit", "0", "0.3")],
    { ...opts, auto: true, from: undefined, side: "long", mode: "post-only" },
  );
  assert.equal(p.action, "rotate");
  assert.deepEqual(
    [
      p.close?.quantity,
      p.open?.quantity,
      p.close?.price,
      p.open?.price,
      p.open?.baseSize,
    ],
    ["9", "6", "101", "99", "1.8"],
  );
  assert.equal(plan(markets, { ...opts, side: "long" }).action, "skip");
});
