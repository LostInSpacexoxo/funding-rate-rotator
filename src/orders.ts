import { D, check, positive, type Exchange } from "./model.js";
import { credentials, type Clients } from "./clients.js";
import type { Leg } from "./plan.js";

export interface Trader {
  submit(leg: Leg): Promise<{ id: string; filled?: boolean }>;
  filled(leg: Leg, id: string): Promise<boolean>;
  cancel(symbol: string, id: string): Promise<boolean>;
}

// Only convert at SDK boundaries that mandate a JS number.
function numeric(value: string) {
  const n = new D(value),
    wire = n.toNumber();
  check(Number.isFinite(wire) && n.eq(wire), "Lossy numeric conversion");
  return wire;
}
function receipt(id: unknown, filled = false) {
  check(
    (typeof id === "string" || Number.isSafeInteger(id)) &&
      /^[A-Za-z0-9._:-]{1,128}$/.test(String(id)),
    "Missing or unsafe order ID",
  );
  return { id: String(id), filled };
}
const same = (actual: unknown, expected: string) =>
  actual != null && new D(String(actual)).eq(expected);

export function trader(
  sdk: Clients,
  exchange: Exchange,
  env: NodeJS.ProcessEnv,
): Trader {
  const auth = credentials(exchange, env);
  switch (exchange) {
    case "gateio": {
      const c = sdk.gateio(...auth.slice(0, 2)),
        settle = "usdt";
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.submitFuturesOrder({
            settle,
            contract: symbol,
            size: numeric(
              positive(quantity)
                .mul(side === "buy" ? 1 : -1)
                .toFixed(),
            ),
            price,
            tif: mode === "ioc" ? "ioc" : "poc",
            reduce_only: reduceOnly,
          });
          return receipt(
            r.id,
            r.finish_as === "filled" &&
              same(r.left, "0") &&
              r.size != null &&
              new D(r.size).abs().eq(quantity),
          );
        },
        async filled({ quantity }, order_id) {
          const r = await c.getFuturesOrder({ settle, order_id });
          return (
            String(r.id) === order_id &&
            r.finish_as === "filled" &&
            same(r.left, "0") &&
            new D(r.size).abs().eq(quantity)
          );
        },
        async cancel(_, order_id) {
          const r = await c.cancelFuturesOrder({ settle, order_id });
          return String(r.id) === order_id && r.finish_as === "cancelled";
        },
      };
    }
    case "kucoin": {
      const c = sdk.kucoin(...auth);
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.submitOrder({
            symbol,
            side,
            clientOid: c.generateNewOrderID(),
            type: "limit",
            leverage: 1,
            size: numeric(quantity),
            price,
            timeInForce: mode === "ioc" ? "IOC" : "GTC",
            postOnly: mode === "post-only",
            reduceOnly,
          });
          return receipt(r.data.orderId);
        },
        async filled({ quantity }, orderId) {
          const { data } = await c.getOrderByOrderId({ orderId });
          return (
            data.id === orderId &&
            !data.isActive &&
            same(data.dealSize, quantity)
          );
        },
        async cancel(_, orderId) {
          return (
            await c.cancelOrderById({ orderId })
          ).data.cancelledOrderIds.includes(orderId);
        },
      };
    }
    case "coinbase": {
      const c = sdk.coinbase(...auth.slice(0, 2));
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const post = mode === "post-only";
          const p = {
            instrument_name: symbol,
            amount: numeric(quantity),
            price: numeric(price),
            type: "limit",
            post_only: post,
            reject_post_only: post,
            time_in_force: post ? "good_til_cancelled" : "immediate_or_cancel",
            reduce_only: reduceOnly,
          } as const;
          const { order } = await (side === "buy"
            ? c.submitBuy(p)
            : c.submitSell(p));
          return receipt(
            order.order_id,
            order.order_state === "filled" &&
              same(order.filled_amount, quantity),
          );
        },
        async filled({ quantity }, order_id) {
          const order = await c.getOrderState({ order_id });
          return (
            order.order_id === order_id &&
            order.order_state === "filled" &&
            same(order.filled_amount, quantity)
          );
        },
        async cancel(_, order_id) {
          const r = await c.cancelOrder({ order_id });
          return r.order_id === order_id && r.order_state === "cancelled";
        },
      };
    }
    case "hyperliquid": {
      const c = sdk.hyperliquid(auth[0], auth[1]);
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.submitLimitOrder({
            symbol,
            side,
            size: quantity,
            price,
            reduceOnly,
            ...(mode === "ioc" ? { timeInForce: "IOC" } : { postOnly: true }),
          });
          check(r.status === "ok");
          const status = r.response.data.statuses[0];
          check(!("error" in status));
          return "filled" in status
            ? receipt(status.filled.oid, same(status.filled.totalSz, quantity))
            : receipt(status.resting.oid);
        },
        async filled({ quantity }, oid) {
          const r = await c.getOrderStatus({ oid });
          return (
            r.status === "order" &&
            r.order.status === "filled" &&
            String(r.order.order.oid) === oid &&
            same(r.order.order.origSz, quantity)
          );
        },
        async cancel(symbol, id) {
          const r = await c.cancelOrders({
            cancels: [{ a: symbol, o: numeric(id) }],
          });
          return r.status === "ok" && r.response.data.statuses[0] === "success";
        },
      };
    }
    case "kraken": {
      const c = sdk.kraken(...auth.slice(0, 2));
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const { sendStatus: r } = await c.submitOrder({
            symbol,
            side,
            size: numeric(quantity),
            limitPrice: numeric(price),
            orderType: mode === "ioc" ? "ioc" : "post",
            reduceOnly,
          });
          check(["placed", "filled", "partiallyFilled"].includes(r.status));
          return receipt(r.order_id);
        },
        async filled({ quantity }, id) {
          const { orders } = await c.getOrderStatus({ orderIds: [id] });
          return orders.some(
            (r) =>
              r.order.orderId === id &&
              r.status === "FULLY_EXECUTED" &&
              same(r.order.filled, quantity),
          );
        },
        async cancel(_, order_id) {
          return (
            (await c.cancelOrder({ order_id })).cancelStatus.status ===
            "cancelled"
          );
        },
      };
    }
    case "htx": {
      const c = sdk.htx(...auth.slice(0, 2));
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const { data } = await c.submitLinearSwapCrossOrder({
            contract_code: symbol,
            direction: side,
            volume: numeric(quantity),
            price,
            lever_rate: 1,
            offset: "both",
            order_price_type: mode === "ioc" ? "ioc" : "post_only",
            reduce_only: reduceOnly ? 1 : 0,
          });
          return receipt(data.order_id_str ?? data.order_id);
        },
        async filled({ symbol, quantity }, order_id) {
          const { data } = await c.getLinearSwapCrossOrderInfo({
            contract_code: symbol,
            order_id,
          });
          return data.some(
            (r) =>
              r.order_id_str === order_id &&
              r.status === 6 &&
              same(r.trade_volume, quantity),
          );
        },
        async cancel(contract_code, order_id) {
          return (
            await c.cancelLinearSwapCrossOrder({ contract_code, order_id })
          ).data.successes
            .split(",")
            .includes(order_id);
        },
      };
    }
    case "binance": {
      const c = sdk.binance(...auth.slice(0, 2));
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.submitNewOrder({
            symbol,
            side: side === "buy" ? "BUY" : "SELL",
            type: "LIMIT",
            quantity: numeric(quantity),
            price: numeric(price),
            timeInForce: mode === "ioc" ? "IOC" : "GTX",
            reduceOnly: reduceOnly ? "true" : "false",
            newOrderRespType: "RESULT",
          });
          return receipt(
            r.orderId,
            r.status === "FILLED" && same(r.executedQty, quantity),
          );
        },
        async filled({ symbol, quantity }, orderId) {
          const r = await c.getOrder({ symbol, orderId });
          return (
            String(r.orderId) === orderId &&
            r.status === "FILLED" &&
            same(r.executedQty, quantity)
          );
        },
        async cancel(symbol, orderId) {
          const r = await c.cancelOrder({ symbol, orderId });
          return String(r.orderId) === orderId && r.status === "CANCELED";
        },
      };
    }
    case "bybit": {
      const c = sdk.bybit(...auth.slice(0, 2)),
        category = "linear";
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.submitOrder({
            category,
            symbol,
            side: side === "buy" ? "Buy" : "Sell",
            orderType: "Limit",
            qty: quantity,
            price,
            timeInForce: mode === "ioc" ? "IOC" : "PostOnly",
            reduceOnly,
          });
          check(r.retCode === 0);
          return receipt(r.result.orderId);
        },
        async filled({ symbol, quantity }, orderId) {
          const r = await c.getHistoricOrders({ category, symbol, orderId });
          return (
            r.retCode === 0 &&
            r.result.list.some(
              (row) =>
                row.orderId === orderId &&
                row.orderStatus === "Filled" &&
                same(row.cumExecQty, quantity),
            )
          );
        },
        async cancel(symbol, orderId) {
          const r = await c.cancelOrder({ category, symbol, orderId });
          return r.retCode === 0 && r.result.orderId === orderId;
        },
      };
    }
    case "okx": {
      const c = sdk.okx(...auth);
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const [r] = await c.submitOrder({
            instId: symbol,
            tdMode: "cross",
            side,
            sz: quantity,
            px: price,
            ordType: mode === "ioc" ? "ioc" : "post_only",
            reduceOnly,
          });
          check(r.sCode === "0");
          return receipt(r.ordId);
        },
        async filled({ symbol, quantity }, ordId) {
          const [r] = await c.getOrderDetails({ instId: symbol, ordId });
          return (
            r.ordId === ordId &&
            r.state === "filled" &&
            same(r.accFillSz, quantity)
          );
        },
        async cancel(instId, ordId) {
          const [r] = await c.cancelOrder({ instId, ordId });
          return r.sCode === "0" && r.ordId === ordId;
        },
      };
    }
    case "bitget": {
      const c = sdk.bitget(...auth),
        productType = "USDT-FUTURES";
      return {
        async submit({ symbol, side, quantity, price, mode, reduceOnly }) {
          const r = await c.futuresSubmitOrder({
            symbol,
            productType,
            marginMode: "crossed",
            marginCoin: "USDT",
            side,
            size: quantity,
            price,
            orderType: "limit",
            force: mode === "ioc" ? "ioc" : "post_only",
            reduceOnly: reduceOnly ? "YES" : "NO",
          });
          check(r.code === "00000");
          return receipt(r.data.orderId);
        },
        async filled({ symbol, quantity }, orderId) {
          const { data } = await c.getFuturesOrder({
            symbol,
            productType,
            orderId,
          });
          return (
            data.orderId === orderId &&
            data.state === "filled" &&
            same(data.baseVolume, quantity)
          );
        },
        async cancel(symbol, orderId) {
          const r = await c.futuresCancelOrder({
            symbol,
            productType,
            orderId,
          });
          return r.code === "00000" && r.data.orderId === orderId;
        },
      };
    }
  }
}
