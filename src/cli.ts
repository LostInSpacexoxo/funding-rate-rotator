#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  cancel,
  disclosure,
  plan,
  rotate,
  scan,
  status,
  type Exchange,
  type PlanOptions,
} from "./index.js";
import { check, RotatorError, assets } from "./model.js";
import { limits } from "./plan.js";
import { validKey } from "./journal.js";

const help = `funding-rate-rotator 0.1.0

  scan    --symbols BTC,ETH,SOL [--exchanges binance,bybit]
  plan    --symbol BTC --from binance --side short --notional 1000 [--to bybit]
  plan    --symbol BTC --auto [--side short] [--notional 1000]
  rotate  (plan options) [--idempotency-key ID] [--journal FILE]
  status  [--journal FILE] [--idempotency-key ID]
  cancel  --idempotency-key ID [--journal FILE]

Plan and rotate options
  --mode ioc|post-only        default ioc
  --fee-bps N                 assumed per-leg fee, default 6 IOC or 2 passive
  --min-apr-pickup N          net percentage points, default 0
  --max-notional N            default 10000
  --max-slippage-bps N        worst limit vs mid, default 25
  --max-payback-hours N       default 168
  --allow-exchanges LIST      comma-separated venue names
  --allow-symbols LIST        comma-separated base assets

Rotate and cancel simulate unless both --live --confirm-live are present.
Live rotation requires --from, --side, --notional, --idempotency-key,
both allowlists and all three --max-* limits. Use status to review uncertainty.
${disclosure}`;

const string = { type: "string" } as const,
  boolean = { type: "boolean" } as const;
const csv = (value?: string) => value?.split(",").map((s) => s.trim());
const bases = (value?: string) => csv(value)?.map((s) => s.toUpperCase());
const venues = (value?: string) => csv(value) as Exchange[] | undefined;
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    args.includes("--help")
  )
    return console.log(help);
  if (args.includes("--live")) console.error(disclosure);
  const { values: v, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      symbols: string,
      symbol: string,
      exchanges: string,
      from: string,
      to: string,
      side: string,
      notional: string,
      auto: boolean,
      mode: string,
      "fee-bps": string,
      "min-apr-pickup": string,
      "max-notional": string,
      "max-slippage-bps": string,
      "max-payback-hours": string,
      "allow-exchanges": string,
      "allow-symbols": string,
      journal: string,
      "idempotency-key": string,
      live: boolean,
      "confirm-live": boolean,
    },
  });
  check(tokens.length === Object.keys(v).length, "Duplicate option");
  const common = ["journal", "idempotency-key"],
    trading = [...common, "live", "confirm-live"];
  const planning = [
    "symbol",
    "from",
    "to",
    "side",
    "notional",
    "auto",
    "mode",
    "fee-bps",
    "min-apr-pickup",
    "max-notional",
    "max-slippage-bps",
    "max-payback-hours",
    "allow-exchanges",
    "allow-symbols",
  ];
  const allowed: Record<string, string[]> = {
    scan: ["symbols", "exchanges"],
    plan: planning,
    rotate: [...planning, ...trading],
    status: common,
    cancel: trading,
  };
  check(
    Object.hasOwn(allowed, command) &&
      Object.keys(v).every((key) => allowed[command].includes(key)),
    "Unexpected command or option. See --help",
  );
  check(
    v.live === v["confirm-live"],
    "Live execution requires --live --confirm-live together",
  );
  const execution = {
    journal: v.journal,
    idempotencyKey: v["idempotency-key"],
    dryRun: v.live !== true,
    confirmLive: v["confirm-live"],
  };
  if (command === "status") return status(v.journal, execution.idempotencyKey);
  if (command === "cancel") {
    const idempotencyKey = execution.idempotencyKey;
    validKey(idempotencyKey);
    return cancel({ ...execution, idempotencyKey });
  }
  if (command === "scan") {
    const result = await scan({
      symbols: assets(bases(v.symbols) ?? ["BTC"]),
      exchanges: venues(v.exchanges),
    });
    if (!result.markets.length) process.exitCode = 1;
    return result;
  }
  check(v.symbol, "Specify --symbol");
  check(v.auto || (v.side && v.notional), "Specify --side and --notional");
  const o: PlanOptions = {
    base: v.symbol.toUpperCase(),
    from: v.from as Exchange,
    to: v.to as Exchange,
    auto: v.auto,
    side: (v.side ?? "short") as PlanOptions["side"],
    notional: v.notional ?? "1000",
    mode: v.mode as PlanOptions["mode"],
    feeBps: v["fee-bps"],
    minAprPickup: v["min-apr-pickup"],
    maxNotional: v["max-notional"],
    maxSlippageBps: v["max-slippage-bps"],
    maxPaybackHours: v["max-payback-hours"],
    allowSymbols: bases(v["allow-symbols"]),
    allowExchanges: venues(v["allow-exchanges"]),
  };
  if (command === "rotate") return rotate({ ...o, ...execution });
  const l = limits(o);
  const result = l.permitted
    ? await scan({
        symbols: [o.base],
        exchanges: o.from && o.to ? [o.from, o.to] : l.allowed,
      })
    : { markets: [], unavailable: [] };
  return { ...plan(result.markets, o), unavailable: result.unavailable };
}

try {
  const result = await main();
  if (result !== undefined) {
    console.log(JSON.stringify(result, null, 2));
    if ("outcome" in result && result.outcome === "review")
      process.exitCode = 1;
  }
} catch (error) {
  console.error(
    error instanceof RotatorError
      ? error.message
      : "Command failed. Check options, journal access and status before retrying.",
  );
  process.exitCode = 1;
}
