import test from "node:test";
import assert from "node:assert/strict";
import { loopback, hyper, meta, rpc } from "./server.js";
import { collect } from "../src/scan.js";
import { exchanges } from "../src/model.js";

const symbol = "BTCUSDT",
  fundingRate = "0.0008",
  indexPrice = "101",
  markPrice = "100",
  openInterest = "10";
const book = { bids: [["99", "2"]], asks: [["101", "3"]] };
const prices = { markPrice, indexPrice, openInterest };
const ku = (data: unknown) => ({ code: "200000", data });
const ok = (item: unknown) => ({ code: "0", msg: "", data: [item] });
const by = (result: unknown) => ({ retCode: 0, result });
const bg = (data: unknown) => ({ code: "00000", data });
const ht = (data: unknown) => ({ status: "ok", data });
const responses: Record<string, unknown> = {
  "/futures/usdt/contracts/BTC_USDT": {
    funding_rate: fundingRate,
    funding_interval: 28800,
    mark_price: 100,
    index_price: 101,
    position_size: 100,
    quanto_multiplier: ".1",
    order_price_round: "1",
  },
  "/futures/usdt/order_book": {
    bids: [{ p: "99", s: 20 }],
    asks: [{ p: "101", s: 30 }],
  },
  "/api/v1/contracts/XBTUSDTM": ku({
    ...prices,
    fundingFeeRate: fundingRate,
    fundingRateGranularity: 28800000,
    tickSize: 1,
    lotSize: 1,
    multiplier: 1,
  }),
  "/api/v1/level2/depth100": ku(book),
  "/api/v2/public/get_instrument": rpc({ tick_size: 1, contract_size: 1 }),
  "/api/v2/public/get_order_book": rpc({
    ...book,
    mark_price: 100,
    index_price: 101,
    open_interest: 10,
    funding_8h: fundingRate,
  }),
  "/derivatives/api/v3/tickers/PF_XBTUSD": {
    result: "success",
    ticker: { ...prices, relativeFundingRate: "0.0001" },
  },
  "/derivatives/api/v3/instruments": {
    result: "success",
    instruments: [
      {
        symbol: "PF_XBTUSD",
        tradeable: true,
        tickSize: 1,
        contractValueTradePrecision: 0,
      },
    ],
  },
  "/derivatives/api/v3/orderbook": { result: "success", orderBook: book },
  "/linear-swap-api/v1/swap_funding_rate": ht({
    funding_rate: "0.0004",
    funding_time: "1000",
    next_funding_time: "14401000",
  }),
  "/linear-swap-api/v1/swap_contract_info": ht([
    { contract_size: 1, price_tick: 1 },
  ]),
  "/linear-swap-api/v1/swap_open_interest": ht([{ volume: 10 }]),
  "/linear-swap-api/v1/swap_index": ht([{ index_price: 101 }]),
  "/linear-swap-ex/market/depth": { status: "ok", tick: book },
  "/index/market/history/linear_swap_mark_price_kline": ht([{ close: 100 }]),
  "/fapi/v1/premiumIndex": { ...prices, lastFundingRate: "0.0002" },
  "/fapi/v1/openInterest": { openInterest },
  "/fapi/v1/fundingInfo": [{ symbol, fundingIntervalHours: 2 }],
  "/fapi/v1/depth": book,
  "/fapi/v1/exchangeInfo": {
    symbols: [
      {
        symbol,
        status: "TRADING",
        contractType: "PERPETUAL",
        filters: [
          { filterType: "LOT_SIZE", stepSize: 1 },
          { filterType: "PRICE_FILTER", tickSize: 1 },
        ],
      },
    ],
  },
  "/v5/market/tickers": by({ list: [{ ...prices, fundingRate }] }),
  "/v5/market/instruments-info": by({
    list: [
      {
        fundingInterval: 480,
        priceFilter: { tickSize: 1 },
        lotSizeFilter: { qtyStep: 1 },
      },
    ],
  }),
  "/v5/market/orderbook": by({ b: book.bids, a: book.asks }),
  "/api/v5/public/funding-rate": ok({
    fundingRate,
    fundingTime: "1000",
    nextFundingTime: "28801000",
  }),
  "/api/v5/public/instruments": ok({
    ctVal: 1,
    ctValCcy: "BTC",
    tickSz: 1,
    lotSz: 1,
  }),
  "/api/v5/public/open-interest": ok({ oi: 10 }),
  "/api/v5/public/mark-price": ok({ markPx: 100 }),
  "/api/v5/market/index-tickers": ok({ idxPx: 101 }),
  "/api/v5/market/books": ok(book),
  "/api/v2/mix/market/merge-depth": bg(book),
  "/api/v2/mix/market/contracts": bg([
    {
      fundInterval: "8",
      pricePlace: "1",
      priceEndStep: "10",
      sizeMultiplier: "1",
    },
  ]),
  "/api/v2/mix/market/ticker": bg([
    { ...prices, holdingAmount: "10", fundingRate },
  ]),
  ...hyper,
  metaAndAssetCtxs: [
    meta,
    [{ funding: "0.0001", markPx: "100", oraclePx: "101", openInterest }],
  ],
  l2Book: { levels: [[{ px: "99", sz: "2" }], [{ px: "101", sz: "3" }]] },
};

test("ten keyless SDKs normalize hours, percent APR, base OI and L2", async (t) => {
  const { sdk } = await loopback(
    t,
    (req) =>
      responses[
        req.path === "/info"
          ? req.body.type
          : req.path === "/api/v2"
            ? req.path + "/" + req.body.method
            : req.path
      ],
  );
  const { markets, unavailable } = await collect({ symbols: ["BTC"] }, sdk);
  assert.deepEqual(unavailable, []);
  assert.deepEqual(
    markets.map((m) => m.exchange),
    exchanges,
  );
  for (const m of markets) {
    assert.deepEqual(
      [m.rate8h, m.aprPct, m.mark, m.index, m.openInterest, m.bids, m.asks],
      [fundingRate, "87.6", "100", "101", "10", book.bids, book.asks],
      m.exchange,
    );
  }
});

test("malformed depth or an unavailable asset does not discard other markets", async (t) => {
  const { sdk } = await loopback(t, (req) => {
    if (
      req.query.get("symbol") === "ETHUSDT" &&
      req.path === "/v5/market/orderbook"
    )
      return by({ b: [], a: [] });
    return responses[req.path];
  });
  const r = await collect(
    { symbols: ["ETH", "BTC"], exchanges: ["bybit"] },
    sdk,
  );
  assert.deepEqual(r.unavailable, [{ base: "ETH", exchange: "bybit" }]);
  assert.equal(r.markets[0].base, "BTC");
});
