import { Decimal } from "decimal.js";

export const D = Decimal.clone({ precision: 50 });
export type Value = Decimal.Value;
export const exchanges = [
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const;
export type Exchange = (typeof exchanges)[number];
export const disclosure =
  "@siebly/hyperliquid-api attempts referral code SIEBLY and may request 0.1% builder-fee approval with a main wallet. Approved orders include the builder fee.";

export class RotatorError extends Error {}
export function check(
  ok: unknown,
  message = "Invalid market data",
): asserts ok {
  if (!ok) throw new RotatorError(message);
}
export function decimal(value: Value | undefined) {
  const n = new D(value!);
  check(n.isFinite() && n.abs().lte("1e30") && n.dp() <= 40, "Invalid decimal");
  return n;
}
export function positive(value: Value | undefined) {
  const n = decimal(value);
  check(n.gt(0), "Expected a positive value");
  return n;
}
export function assets(values: readonly string[]) {
  check(
    values.length &&
      values.every((s) => typeof s === "string" && /^[A-Z0-9]{1,20}$/.test(s)),
    "Invalid base symbols",
  );
  return [...new Set(values)];
}
export function venues(values: readonly Exchange[]) {
  check(
    values.length && values.every((v) => exchanges.includes(v)),
    "Invalid exchanges",
  );
  return [...new Set(values)];
}

export type Level = [price: string, baseSize: string];
export interface Market {
  exchange: Exchange;
  base: string;
  symbol: string;
  fundingRate: string;
  intervalHours: string;
  rate8h: string;
  aprPct: string;
  mark: string;
  index: string;
  openInterest: string;
  bids: Level[];
  asks: Level[];
  tick: string;
  step: string;
  contractSize: string;
  minQty: string;
  minNotional: string;
}

type Book = {
  bids: readonly (readonly Value[])[];
  asks: readonly (readonly Value[])[];
};
export interface Quote extends Book {
  symbol: string;
  rate: Value | undefined;
  hours: Value;
  mark: Value | undefined;
  index: Value | undefined;
  oi: Value | undefined;
  tick: Value | undefined;
  step: Value | undefined;
  contractSize?: Value;
  minQty?: Value;
  minNotional?: Value;
}

export function normalize(exchange: Exchange, base: string, q: Quote): Market {
  const rate = decimal(q.rate),
    hours = positive(q.hours),
    multiplier = positive(q.contractSize ?? 1);
  const levels = (rows: Book["bids"], direction: number): Level[] =>
    rows
      .map(([price, size]): Level => [
        positive(price).toFixed(),
        positive(size).mul(multiplier).toFixed(),
      ])
      .sort((a, b) => direction * new D(a[0]).cmp(b[0]));
  const bids = levels(q.bids, -1),
    asks = levels(q.asks, 1);
  check(bids.length && asks.length && new D(bids[0][0]).lt(asks[0][0]));
  const oi = decimal(q.oi),
    minimum = decimal(q.minNotional ?? 0);
  check(oi.gte(0) && minimum.gte(0) && hours.lte(24));
  return {
    exchange,
    base,
    symbol: q.symbol,
    fundingRate: rate.toFixed(),
    intervalHours: hours.toFixed(),
    rate8h: rate.mul(8).div(hours).toFixed(),
    aprPct: rate.mul(876000).div(hours).toFixed(),
    mark: positive(q.mark).toFixed(),
    index: positive(q.index).toFixed(),
    openInterest: oi.mul(multiplier).toFixed(),
    bids,
    asks,
    tick: positive(q.tick).toFixed(),
    step: positive(q.step).toFixed(),
    contractSize: multiplier.toFixed(),
    minQty: positive(q.minQty ?? q.step).toFixed(),
    minNotional: minimum.toFixed(),
  };
}
