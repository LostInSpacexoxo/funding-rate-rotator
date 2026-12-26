import { RestClient as Gate } from "gateio-api";
import { FuturesClient as Kucoin } from "kucoin-api";
import { CBAdvancedTradeGlobalClient as Coinbase } from "coinbase-api";
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api";
import { DerivativesClient as Kraken } from "@siebly/kraken-api";
import { FuturesClient as Htx } from "@siebly/htx-api";
import { USDMClient as Binance } from "binance";
import { RestClientV5 as Bybit } from "bybit-api";
import { RestClient as Okx } from "okx-api";
import { RestClientV2 as Bitget } from "bitget-api";
import { check, type Exchange } from "./model.js";

const tracing = () =>
  [
    "GATE",
    "KUCOIN",
    "CB",
    "KRAKEN",
    "HTX",
    "BYBIT",
    "BITGET",
    "OKX",
    "BINANCE",
    "HYPERLIQUID",
  ].some((prefix) => process.env[prefix + "TRACE"]);
const traceAtImport = tracing();

// Only the internal loopback tests supply a transport address.
export function clients(baseUrl?: string) {
  check(!baseUrl || /^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl));
  const options = baseUrl ? { baseUrl } : {};
  return {
    gateio: (apiKey?: string, apiSecret?: string) =>
      new Gate({ ...options, apiKey, apiSecret }),
    kucoin: (apiKey?: string, apiSecret?: string, apiPassphrase?: string) =>
      new Kucoin({ ...options, apiKey, apiSecret, apiPassphrase }),
    coinbase: (apiKey?: string, apiSecret?: string) =>
      new Coinbase({ ...options, apiKey, apiSecret }),
    hyperliquid: (privateKey?: string, accountAddress?: string) =>
      new Hyperliquid({ ...options, privateKey, accountAddress }),
    kraken: (apiKey?: string, apiSecret?: string) =>
      new Kraken({ ...options, apiKey, apiSecret }),
    htx: (apiKey?: string, apiSecret?: string) =>
      new Htx({ ...options, apiKey, apiSecret }),
    binance: (api_key?: string, api_secret?: string) =>
      new Binance({ ...options, api_key, api_secret, disableTimeSync: true }),
    bybit: (key?: string, secret?: string) =>
      new Bybit({
        ...options,
        key,
        secret,
        syncTimeBeforePrivateRequests: false,
      }),
    okx: (apiKey?: string, apiSecret?: string, apiPass?: string) =>
      new Okx({ ...options, apiKey, apiSecret, apiPass }),
    bitget: (apiKey?: string, apiSecret?: string, apiPass?: string) =>
      new Bitget({ ...options, apiKey, apiSecret, apiPass }),
  };
}
export type Clients = ReturnType<typeof clients>;
export function credentials(
  exchange: Exchange,
  env: NodeJS.ProcessEnv,
): [string, string, string?] {
  check(!traceAtImport && !tracing(), "Disable SDK tracing before trading");
  const read = (suffix: string) => {
    const value = env[exchange.toUpperCase() + "_" + suffix];
    check(value && value.trim(), "Missing credentials for " + exchange);
    return value;
  };
  if (exchange === "hyperliquid")
    return [read("PRIVATE_KEY"), read("ACCOUNT_ADDRESS")];
  return [
    read("API_KEY"),
    read("API_SECRET"),
    ["okx", "bitget", "kucoin"].includes(exchange)
      ? read("API_PASSPHRASE")
      : undefined,
  ];
}
