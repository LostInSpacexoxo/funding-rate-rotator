import { normalize, type Exchange } from "../src/model.js";
import type { PlanOptions } from "../src/plan.js";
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
