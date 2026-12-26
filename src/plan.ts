import {
  D,
  check,
  positive,
  decimal,
  venues,
  assets,
  exchanges,
  type Market,
  type Exchange,
  type Value,
} from "./model.js";

export interface PlanOptions {
  base: string;
  from?: Exchange;
  to?: Exchange;
  auto?: boolean;
  side: "long" | "short";
  notional: Value;
  mode?: "ioc" | "post-only";
  feeBps?: Value;
  maxNotional?: Value;
  maxSlippageBps?: Value;
  maxPaybackHours?: Value;
  minAprPickup?: Value;
  allowSymbols?: readonly string[];
  allowExchanges?: readonly Exchange[];
}
export interface Leg {
  exchange: Exchange;
  symbol: string;
  side: "buy" | "sell";
  mode: "ioc" | "post-only";
  reduceOnly: boolean;
  quantity: string;
  baseSize: string;
  price: string;
  vwap: string;
  halfSpread: string;
  slippage: string;
  fee: string;
  slippageBps: string;
}

export function limits(o: PlanOptions) {
  assets([o.base]);
  if (o.from !== undefined) venues([o.from]);
  if (o.to !== undefined) venues([o.to]);
  check(o.auto === true || o.from, "Specify current exchange or auto");
  check(o.side === "short" || o.side === "long", "Invalid side");
  check(
    o.mode === undefined || o.mode === "ioc" || o.mode === "post-only",
    "Invalid mode",
  );
  const fee = decimal(o.feeBps ?? (o.mode === "post-only" ? 2 : 6)),
    slip = decimal(o.maxSlippageBps ?? 25),
    pickup = decimal(o.minAprPickup ?? 0);
  check(
    fee.gte(0) && slip.gte(0) && slip.lt(10000) && pickup.gte(0),
    "Invalid fee or risk limits",
  );
  const allowed = venues(o.allowExchanges ?? exchanges);
  const notional = positive(o.notional),
    cap = positive(o.maxNotional ?? 10000);
  return {
    fee,
    slip,
    pickup,
    allowed,
    notional,
    cap,
    hours: positive(o.maxPaybackHours ?? 168),
    permitted:
      assets(o.allowSymbols ?? [o.base]).includes(o.base) &&
      notional.lte(cap) &&
      (!o.from || allowed.includes(o.from)) &&
      (!o.to || allowed.includes(o.to)),
  };
}

// Least common base lot lets both legs represent exactly the same exposure.
function commonLot(a: Market, b: Market) {
  const lot = (m: Market) => positive(m.step).times(positive(m.contractSize));
  let x = lot(a),
    y = lot(b);
  const product = x.mul(y);
  while (!y.isZero()) [x, y] = [y, x.mod(y)];
  return product.div(x);
}

function leg(
  m: Market,
  size: InstanceType<typeof D>,
  close: boolean,
  o: PlanOptions,
  l: ReturnType<typeof limits>,
): Leg | undefined {
  const buy = (o.side === "short") === close,
    mode = o.mode ?? "ioc";
  const [bid, ask] = [positive(m.bids[0][0]), positive(m.asks[0][0])];
  const mid = bid.plus(ask).div(2),
    best = buy ? ask : bid;
  const qty = size.div(m.contractSize);
  if (qty.lt(m.minQty) || size.mul(m.mark).gt(l.cap)) return;
  let remaining = size,
    total = new D(0),
    last = best;
  for (const [px, amount] of buy ? m.asks : m.bids) {
    const take = D.min(remaining, positive(amount));
    last = positive(px);
    total = total.plus(take.mul(last));
    remaining = remaining.minus(take);
    if (remaining.isZero()) break;
  }
  if (!remaining.isZero() || total.gt(l.cap)) return;
  // Cost a passive order conservatively at the crossing VWAP too.
  const passive = mode === "post-only";
  const target = passive ? (buy ? bid : ask) : last;
  const tick = positive(m.tick);
  const price = target
    .div(tick)
    .toDP(0, buy !== passive ? D.ROUND_CEIL : D.ROUND_FLOOR)
    .mul(tick);
  const bps = price.minus(mid).abs().mul(10000).div(mid);
  if (
    !price.gt(0) ||
    bps.gt(l.slip) ||
    size.mul(price).gt(l.cap) ||
    size.mul(price).lt(m.minNotional)
  )
    return;
  const fees = l.fee.plus(m.exchange === "hyperliquid" ? 10 : 0);
  return {
    exchange: m.exchange,
    symbol: m.symbol,
    side: buy ? "buy" : "sell",
    mode,
    reduceOnly: close,
    quantity: qty.toFixed(),
    baseSize: size.toFixed(),
    price: price.toFixed(),
    vwap: total.div(size).toFixed(),
    halfSpread: ask.minus(bid).mul(size).div(2).toFixed(),
    slippage: total.minus(best.mul(size)).abs().toFixed(),
    fee: total.mul(fees).div(10000).toFixed(),
    slippageBps: bps.toFixed(),
  };
}
export interface Proposal {
  action: "rotate" | "skip";
  reason?: string;
  close: Leg;
  open: Leg;
  cost: string;
  aprPickupPct: string;
  netAprPickupPct: string;
  paybackHours: string;
  notional: string;
}
export type Plan =
  Proposal | { action: "skip"; reason: string; close?: never; open?: never };

export function plan(markets: readonly Market[], o: PlanOptions): Plan {
  const l = limits(o);
  if (!l.permitted)
    return { action: "skip", reason: "Outside notional or allowlist limits" };
  const rows = markets.filter(
    (m) => m.base === o.base && l.allowed.includes(m.exchange),
  );
  const apr = (m: Market) => new D(m.aprPct).mul(o.side === "short" ? 1 : -1);
  const source = o.from
    ? rows.find((m) => m.exchange === o.from)
    : rows.sort((a, b) => apr(a).cmp(apr(b)))[0];
  if (!source) return { action: "skip", reason: "Current market unavailable" };
  const candidates: Proposal[] = [];
  for (const m of rows) {
    if (m.exchange === source.exchange || (o.to && m.exchange !== o.to))
      continue;
    const pickup = apr(m).minus(apr(source));
    if (!pickup.isPositive() || pickup.isZero()) continue;
    const lot = commonLot(source, m);
    const size = l.notional
      .div(positive(source.mark).mul(lot))
      .floor()
      .times(lot);
    if (size.isZero()) continue;
    const close = leg(source, size, true, o, l),
      open = leg(m, size, false, o, l);
    if (!close || !open) continue;
    const notional = size.mul(source.mark);
    const cost = D.sum(
      close.halfSpread,
      close.slippage,
      close.fee,
      open.halfSpread,
      open.slippage,
      open.fee,
    );
    const payback = cost.mul(876000).div(notional.mul(pickup));
    const net = pickup.minus(cost.mul(100).div(notional));
    const reason =
      net.lt(l.pickup) || net.lte(0)
        ? "Insufficient net APR pickup"
        : payback.gt(l.hours)
          ? "Payback too long"
          : undefined;
    candidates.push({
      action: reason ? "skip" : "rotate",
      reason,
      close,
      open,
      cost: cost.toFixed(),
      notional: notional.toFixed(),
      aprPickupPct: pickup.toFixed(),
      netAprPickupPct: net.toFixed(),
      paybackHours: payback.toFixed(),
    });
  }
  return (
    candidates.sort((a, b) =>
      a.action === b.action
        ? new D(b.netAprPickupPct).cmp(a.netAprPickupPct)
        : a.action === "rotate"
          ? -1
          : 1,
    )[0] ?? {
      action: "skip",
      reason: "No improving route with sufficient depth inside limits",
    }
  );
}
