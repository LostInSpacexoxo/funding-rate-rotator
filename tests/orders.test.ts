import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync } from "node:crypto";
import { loopback, hyper, rpc, type Request } from "./server.js";
import { exchanges, disclosure, type Exchange } from "../src/model.js";
import { trader } from "../src/orders.js";

const random = () => randomBytes(32).toString("base64");
const symbols: Record<Exchange, string> = {
  gateio: "BTC_USDT",
  kucoin: "XBTUSDTM",
  coinbase: "BTC_USDC-PERPETUAL",
  hyperliquid: "BTC",
  kraken: "PF_XBTUSD",
  htx: "BTC-USDT",
  binance: "BTCUSDT",
  bybit: "BTCUSDT",
  okx: "BTC-USDT-SWAP",
  bitget: "BTCUSDT",
};
const orderId = "123";
const responses: Record<Exchange, unknown> = {
  gateio: { id: 123 },
  kucoin: { code: "200000", data: { orderId } },
  coinbase: rpc({ order: { order_id: orderId } }),
  hyperliquid: {
    status: "ok",
    response: {
      type: "order",
      data: { statuses: [{ resting: { oid: 123 } }] },
    },
  },
  kraken: {
    result: "success",
    sendStatus: { order_id: orderId, status: "placed" },
  },
  htx: { status: "ok", data: { order_id_str: orderId } },
  binance: { orderId },
  bybit: { retCode: 0, result: { orderId } },
  okx: { code: "0", msg: "", data: [{ ordId: orderId, sCode: "0" }] },
  bitget: { code: "00000", data: { orderId } },
};

const fills: Record<Exchange, unknown> = {
  gateio: { id: 123, size: 1, left: 0, finish_as: "filled" },
  kucoin: {
    code: "200000",
    data: { id: orderId, isActive: false, dealSize: 1 },
  },
  coinbase: rpc({ order_id: orderId, order_state: "filled", filled_amount: 1 }),
  hyperliquid: {
    status: "order",
    order: { status: "filled", order: { oid: 123, origSz: "1" } },
  },
  kraken: {
    result: "success",
    orders: [{ order: { orderId, filled: 1 }, status: "FULLY_EXECUTED" }],
  },
  htx: {
    status: "ok",
    data: [{ order_id_str: orderId, status: 6, trade_volume: 1 }],
  },
  binance: { orderId, status: "FILLED", executedQty: "1" },
  bybit: {
    retCode: 0,
    result: { list: [{ orderId, orderStatus: "Filled", cumExecQty: "1" }] },
  },
  okx: {
    code: "0",
    msg: "",
    data: [{ ordId: orderId, state: "filled", accFillSz: "1" }],
  },
  bitget: {
    code: "00000",
    data: { orderId, state: "filled", baseVolume: "1" },
  },
};
const cancellations: Record<Exchange, unknown> = {
  ...responses,
  gateio: { id: 123, finish_as: "cancelled" },
  kucoin: { code: "200000", data: { cancelledOrderIds: [orderId] } },
  coinbase: rpc({ order_id: orderId, order_state: "cancelled" }),
  hyperliquid: {
    status: "ok",
    response: { type: "cancel", data: { statuses: ["success"] } },
  },
  kraken: { result: "success", cancelStatus: { status: "cancelled" } },
  htx: { status: "ok", data: { successes: orderId } },
  binance: { orderId, status: "CANCELED" },
};

function attribution(
  exchange: Exchange,
  { body, headers: h, query: q }: Request,
) {
  switch (exchange) {
    case "gateio":
      assert.ok(h.sign);
      assert.equal(h["x-gate-channel-id"], "gateapinode");
      break;
    case "kucoin":
      assert.ok(h["kc-api-sign"] && h["kc-api-partner-sign"]);
      assert.equal(h["kc-api-partner"], "NODESDKFUTURES");
      break;
    case "coinbase":
      assert.ok(h.authorization?.startsWith("Bearer "));
      assert.ok(body.params.label.startsWith("cbnode"));
      break;
    case "hyperliquid":
      assert.ok(body.signature.r && body.signature.s);
      assert.deepEqual(body.action.builder, {
        b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
        f: 100,
      });
      break;
    case "kraken":
      assert.ok(h.authent);
      assert.equal(body.broker ?? q.get("broker"), "AA56 N84G TOOP ELJQ");
      break;
    case "htx":
      assert.ok(q.has("Signature"));
      assert.equal(body.channel_code, "AA8568bd0c");
      break;
    case "binance":
      assert.ok(body.signature ?? q.get("signature"));
      assert.ok(
        (body.newClientOrderId ?? q.get("newClientOrderId")).startsWith(
          "x-AmC1cKnh",
        ),
      );
      break;
    case "bybit":
      assert.ok(h["x-bapi-sign"]);
      assert.equal(h["x-referer"], "bybitapinode");
      break;
    case "okx":
      assert.ok(h["ok-access-sign"]);
      assert.equal(body.tag, "159881cb7207BCDE");
      break;
    case "bitget":
      assert.ok(h["access-sign"]);
      assert.equal(h["x-channel-api-code"], "hbnni");
      break;
  }
}
for (const exchange of exchanges)
  test(
    exchange + " signs IOC and post-only with SDK attribution",
    async (t) => {
      const prefix = exchange.toUpperCase();
      const env = {
        [prefix + "_API_KEY"]: random(),
        [prefix + "_API_PASSPHRASE"]: random(),
        [prefix + "_API_SECRET"]:
          exchange === "coinbase"
            ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
                .privateKey.export({ format: "pem", type: "sec1" })
                .toString()
            : random(),
        HYPERLIQUID_PRIVATE_KEY: "0x" + randomBytes(32).toString("hex"),
        HYPERLIQUID_ACCOUNT_ADDRESS: "0x" + randomBytes(20).toString("hex"),
      };
      let response = responses[exchange];
      const { sdk, requests } = await loopback(t, ({ path, body }) => {
        if (path === "/info" && body.type !== "orderStatus")
          return hyper[body.type];
        if (body.action?.type === "setReferrer")
          return { status: "ok", response: { type: "default" } };
        if (body.method === "public/auth")
          return rpc({
            access_token: random(),
            expires_in: 120,
            token_type: "bearer",
          });
        return response;
      });
      const client = trader(sdk, exchange, env);
      const leg = {
        symbol: symbols[exchange],
        exchange,
        quantity: "1",
        baseSize: "1",
        price: "100",
        halfSpread: "0",
        slippage: "0",
        fee: "0",
        vwap: "100",
        slippageBps: "0",
        side: "buy",
        mode: "ioc",
        reduceOnly: true,
      } as const;
      for (const mode of ["ioc", "post-only"] as const) {
        const result = await client
          .submit({
            ...leg,
            mode,
            side: mode === "ioc" ? "buy" : "sell",
            reduceOnly: mode === "ioc",
          })
          .catch(() =>
            assert.fail(
              "SDK failed at " + requests.map((r) => r.path).join(", "),
            ),
          );
        assert.equal(result.id, orderId);
      }
      const orders = requests.filter(
        (r) =>
          r.path !== "/info" &&
          r.body.action?.type !== "setReferrer" &&
          r.body.method !== "public/auth",
      );
      assert.equal(orders.length, 2);
      for (const request of orders) attribution(exchange, request);
      if (exchange === "coinbase")
        assert.ok(
          requests
            .find((r) => r.body.method === "public/auth")
            ?.body.params.token.split(".").length === 3,
        );
      if (exchange === "hyperliquid") {
        assert.ok(
          requests.some(
            (r) =>
              r.body.action?.type === "setReferrer" &&
              r.body.action.code === "SIEBLY",
          ),
        );
        assert.match(disclosure, /SIEBLY.*0\.1% builder-fee approval/);
      }
      response = fills[exchange];
      assert.equal(
        await client.filled(leg, orderId).catch(() => false),
        true,
        "full fill",
      );
      assert.equal(
        await client
          .filled({ ...leg, quantity: "2" }, orderId)
          .catch(() => true),
        false,
        "partial fill",
      );
      response = cancellations[exchange];
      assert.equal(
        await client.cancel(leg.symbol, orderId).catch(() => false),
        true,
        "cancel",
      );
    },
  );
