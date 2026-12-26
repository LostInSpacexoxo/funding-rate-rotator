import { clients, type Clients } from "./clients.js";
import {
  D,
  check,
  normalize,
  exchanges,
  assets,
  venues,
  type Exchange,
  type Market,
  type Quote,
} from "./model.js";

const unit = (places: number | string) => new D(10).pow(new D(places).neg());
const interval = (later: string, earlier: string) =>
  new D(later).minus(earlier).div(3600000);

async function quote(
  sdk: Clients,
  exchange: Exchange,
  base: string,
): Promise<Quote> {
  const symbol = base + "USDT";
  const xbt = base === "BTC" ? "XBT" : base;
  switch (exchange) {
    case "gateio": {
      const c = sdk.gateio(),
        p = { settle: "usdt", contract: base + "_USDT" } as const;
      const [m, b] = await Promise.all([
        c.getFuturesContract(p),
        c.getFuturesOrderBook({ ...p, limit: 50 }),
      ]);
      check(!m.in_delisting && m.quanto_multiplier);
      const levels = (rows: typeof b.bids) => rows.map((l) => [l.p, l.s]);
      return {
        symbol: p.contract,
        rate: m.funding_rate,
        hours: new D(m.funding_interval!).div(3600),
        mark: m.mark_price,
        index: m.index_price,
        oi: m.position_size,
        tick: m.order_price_round,
        step: m.enable_decimal ? m.order_size_min : 1,
        minQty: m.order_size_min,
        contractSize: m.quanto_multiplier,
        bids: levels(b.bids),
        asks: levels(b.asks),
      };
    }
    case "kucoin": {
      const c = sdk.kucoin(),
        p = { symbol: xbt + "USDTM" };
      const [{ data: m }, { data: b }] = await Promise.all([
        c.getSymbol(p),
        c.getPartOrderBookLevel2Depth100(p),
      ]);
      check(!m.isInverse && m.multiplier);
      return {
        ...p,
        rate: m.fundingFeeRate,
        hours: new D(m.fundingRateGranularity).div(3600000),
        mark: m.markPrice,
        index: m.indexPrice,
        oi: m.openInterest,
        tick: m.tickSize,
        step: m.lotSize,
        contractSize: m.multiplier,
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "coinbase": {
      const c = sdk.coinbase(),
        p = { instrument_name: base + "_USDC-PERPETUAL" };
      const [m, b] = await Promise.all([
        c.getInstrument(p),
        c.getOrderBook({ ...p, depth: 50 }),
      ]);
      return {
        symbol: p.instrument_name,
        rate: b.funding_8h,
        hours: 8,
        mark: b.mark_price,
        index: b.index_price,
        oi: b.open_interest,
        tick: m.tick_size,
        step: m.contract_size,
        minQty: m.min_trade_amount,
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "hyperliquid": {
      const c = sdk.hyperliquid();
      const [[meta, contexts], b] = await Promise.all([
        c.getPerpAssetContexts(),
        c.getOrderBook({ coin: base }),
      ]);
      const i = meta.universe.findIndex(
          (m) => m.name === base && !m.isDelisted,
        ),
        m = contexts[i];
      const levels = (rows: (typeof b.levels)[0]) =>
        rows.map((l) => [l.px, l.sz]);
      const places = meta.universe[i].szDecimals;
      // Perp prices permit five significant figures or integer prices.
      const tick = D.max(
        unit(new D(6).minus(places).toFixed()),
        D.min(1, unit(new D(4).minus(new D(m.markPx).e).toFixed())),
      );
      return {
        symbol: base,
        rate: m.funding,
        hours: 1,
        mark: m.markPx,
        index: m.oraclePx,
        oi: m.openInterest,
        tick,
        step: unit(places),
        minNotional: 10,
        bids: levels(b.levels[0]),
        asks: levels(b.levels[1]),
      };
    }
    case "kraken": {
      const c = sdk.kraken(),
        p = { symbol: "PF_" + xbt + "USD" };
      const [{ ticker: t }, { instruments }, { orderBook: b }] =
        await Promise.all([
          c.getTicker(p),
          c.getInstruments(),
          c.getOrderbook(p),
        ]);
      const m = instruments.find((row) => row.symbol === p.symbol);
      check(m?.tradeable && !t.suspended);
      return {
        ...p,
        rate: t.relativeFundingRate ?? new D(t.fundingRate!).div(t.indexPrice),
        hours: 1,
        mark: t.markPrice,
        index: t.indexPrice,
        oi: t.openInterest,
        tick: m.tickSize,
        step: unit(m.contractValueTradePrecision!),
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "htx": {
      const c = sdk.htx(),
        p = { contract_code: base + "-USDT" };
      const [
        { data: f },
        {
          data: [m],
        },
        { tick: b },
        {
          data: [oi],
        },
        {
          data: [index],
        },
        {
          data: [mark],
        },
      ] = await Promise.all([
        c.getLinearSwapFundingRate(p),
        c.getLinearSwapContractInfo(p),
        c.getLinearSwapMarketDepth({ ...p, type: "step0" }),
        c.getLinearSwapOpenInterest(p),
        c.getLinearSwapIndexPrice(p),
        c.getLinearSwapMarkKlines({ ...p, period: "1min", size: 1 }),
      ]);
      check(m.contract_size);
      const hours = f.next_funding_time
        ? interval(f.next_funding_time, f.funding_time)
        : interval(
            f.funding_time,
            (await c.getLinearSwapHistoricalFundingRate({ ...p, page_size: 1 }))
              .data.data[0].funding_time,
          );
      return {
        symbol: p.contract_code,
        rate: f.funding_rate,
        hours,
        mark: mark.close,
        index: index.index_price,
        oi: oi.volume,
        contractSize: m.contract_size,
        tick: m.price_tick,
        step: 1,
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "binance": {
      const c = sdk.binance(),
        p = { symbol };
      const [t, info, oi, b, rates] = await Promise.all([
        c.getMarkPrice(p),
        c.getExchangeInfo(),
        c.getOpenInterest(p),
        c.getOrderBook({ ...p, limit: 50 }),
        c.getFundingRates(),
      ]);
      const m = info.symbols.find((s) => s.symbol === symbol);
      check(m?.status === "TRADING" && m.contractType === "PERPETUAL");
      const lot = m.filters.find((f) => f.filterType === "LOT_SIZE"),
        price = m.filters.find((f) => f.filterType === "PRICE_FILTER"),
        minimum = m.filters.find((f) => f.filterType === "MIN_NOTIONAL");
      return {
        symbol,
        rate: t.lastFundingRate,
        hours:
          rates.find((r) => r.symbol === symbol)?.fundingIntervalHours ?? 8,
        mark: t.markPrice,
        index: t.indexPrice,
        oi: oi.openInterest,
        tick: price?.tickSize,
        step: lot?.stepSize,
        minQty: lot?.minQty,
        minNotional: minimum?.notional,
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "bybit": {
      const c = sdk.bybit(),
        p = { symbol, category: "linear" } as const;
      const [
        {
          result: {
            list: [t],
          },
        },
        {
          result: {
            list: [m],
          },
        },
        { result: b },
      ] = await Promise.all([
        c.getTickers(p),
        c.getInstrumentsInfo(p),
        c.getOrderbook({ ...p, limit: 50 }),
      ]);
      return {
        symbol,
        rate: t.fundingRate,
        hours: new D(m.fundingInterval).div(60),
        mark: t.markPrice,
        index: t.indexPrice,
        oi: t.openInterest,
        tick: m.priceFilter.tickSize,
        step: m.lotSizeFilter.qtyStep,
        minQty: m.lotSizeFilter.minOrderQty,
        minNotional: m.lotSizeFilter.minNotionalValue,
        bids: b.b,
        asks: b.a,
      };
    }
    case "okx": {
      const c = sdk.okx(),
        p = { instId: base + "-USDT-SWAP" },
        swap = { ...p, instType: "SWAP" } as const;
      const [[f], [m], [b], [t], [i], [oi]] = await Promise.all([
        c.getFundingRate(p),
        c.getInstruments(swap),
        c.getOrderBook({ ...p, sz: "50" }),
        c.getMarkPrice(swap),
        c.getIndexTickers({ instId: base + "-USDT" }),
        c.getOpenInterest(swap),
      ]);
      check(m.ctVal && m.ctValCcy === base);
      return {
        symbol: p.instId,
        rate: f.fundingRate,
        hours: interval(f.nextFundingTime, f.fundingTime),
        mark: t.markPx,
        index: i.idxPx,
        oi: oi.oi,
        tick: m.tickSz,
        step: m.lotSz,
        minQty: m.minSz,
        contractSize: new D(m.ctVal).mul(m.ctMult || 1),
        bids: b.bids,
        asks: b.asks,
      };
    }
    case "bitget": {
      const c = sdk.bitget(),
        p = { symbol, productType: "USDT-FUTURES" } as const;
      const [
        {
          data: [t],
        },
        {
          data: [m],
        },
        { data: b },
      ] = await Promise.all([
        c.getFuturesTicker(p),
        c.getFuturesContractConfig(p),
        c.getFuturesMergeDepth({ ...p, precision: "scale0", limit: "50" }),
      ]);
      return {
        symbol,
        rate: t.fundingRate,
        hours: m.fundInterval,
        mark: t.markPrice,
        index: t.indexPrice,
        oi: t.holdingAmount,
        tick: unit(m.pricePlace).mul(m.priceEndStep),
        step: m.sizeMultiplier,
        minQty: m.minTradeNum,
        minNotional: m.minTradeUSDT,
        bids: b.bids,
        asks: b.asks,
      };
    }
  }
}

export interface ScanOptions {
  symbols: readonly string[];
  exchanges?: readonly Exchange[];
}
export interface ScanResult {
  markets: Market[];
  unavailable: { base: string; exchange: Exchange }[];
}
export async function collect(
  options: ScanOptions,
  sdk: Clients,
): Promise<ScanResult> {
  const result: ScanResult = { markets: [], unavailable: [] };
  const selected = venues(options.exchanges ?? exchanges);
  for (const base of assets(options.symbols)) {
    const rows = await Promise.allSettled(
      selected.map(async (exchange) =>
        normalize(exchange, base, await quote(sdk, exchange, base)),
      ),
    );
    rows.forEach((row, i) =>
      row.status === "fulfilled"
        ? result.markets.push(row.value)
        : result.unavailable.push({ base, exchange: selected[i] }),
    );
  }
  return result;
}
export function scan(options: ScanOptions) {
  return collect(options, clients());
}
