# funding-rate-rotator

Install from GitHub with Node.js 20 or newer and Git.

```sh
npm install github:LostInSpacexoxo/funding-rate-rotator
npx funding-rate-rotator --help
```

**Hyperliquid fee disclosure.** On the first order or cancellation, `@siebly/hyperliquid-api` attempts to set referral code **SIEBLY**. With a main-wallet key it can also request **0.1% builder-fee approval** in the background. Approval persists until changed or revoked. API wallets cannot grant approval. The SDK includes the builder on orders after confirming approval. The planner budgets the full 10 basis points on every Hyperliquid leg.

Compare linear perpetual funding, price a switch and optionally move the position in two orders. Each invocation makes one decision. **Rotation and cancellation default to simulation.** Scanning and planning need no API keys.

The CLI and ESM library use the Siebly SDKs because they make signing, types and reconnects easy to use. This version uses their REST clients and preserves the SDKs' native order attribution.

## Scan and plan

```sh
npx funding-rate-rotator scan --symbols BTC,ETH,SOL
npx funding-rate-rotator scan --symbols BTC --exchanges binance,bybit

npx funding-rate-rotator plan --symbol BTC --from binance --side short \
  --notional 1000 --min-apr-pickup 2 --max-payback-hours 72

npx funding-rate-rotator plan --symbol ETH --auto --side long --notional 500
```

Use a base asset such as `BTC`. Output is JSON. A scan lists successful markets and any unavailable venue and asset pairs separately. A completely unavailable scan exits 1. Each market includes the native symbol, decimal funding fraction, interval in hours, 8-hour fraction, annualized percentage, mark, index, open interest in base units, price tick, order step and both sides of the book as `[price, baseSize]` levels.

| Venue       | CLI name    | SDK                     | BTC example        |
| ----------- | ----------- | ----------------------- | ------------------ |
| Gate.io     | gateio      | gateio-api              | BTC_USDT           |
| KuCoin      | kucoin      | kucoin-api              | XBTUSDTM           |
| Coinbase    | coinbase    | coinbase-api            | BTC_USDC-PERPETUAL |
| Hyperliquid | hyperliquid | @siebly/hyperliquid-api | BTC                |
| Kraken      | kraken      | @siebly/kraken-api      | PF_XBTUSD          |
| HTX         | htx         | @siebly/htx-api         | BTC-USDT           |
| Binance     | binance     | binance                 | BTCUSDT            |
| Bybit       | bybit       | bybit-api               | BTCUSDT            |
| OKX         | okx         | okx-api                 | BTC-USDT-SWAP      |
| Bitget      | bitget      | bitget-api              | BTCUSDT            |

Coinbase uses the [Global Derivatives gateway](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/guides/derivatives/technical). HTX uses the latest one-minute mark candle close. The scanner derives funding intervals from market metadata or funding timestamps, with hourly periods for Kraken and Hyperliquid, Coinbase's 8-hour field and an 8-hour default for Binance symbols absent from funding adjustments.

Specify `--to` to target a particular venue. Otherwise the planner ranks eligible destinations by net APR pickup. With `--auto` and no source, it models switching from the lowest signed funding yield in the scan. The CLI defaults this hypothetical position to short and 1000 quote units. It never infers an actual account position.

### Reading a plan

- Positive funding benefits the short in this model. The long uses the opposite sign. Multiply the funding fraction by 8 or 8760 and divide by interval hours for the 8-hour equivalent or simple annual return. APR fields multiply that return by 100.
- The planner divides notional by the source mark and rounds down to the largest common base lot. Each leg shows its native order quantity, matching base size and tick-rounded limit. Rounding can leave a residual position.
- Each leg costs half the spread times base size, plus the cost of walking L2 beyond the best price, plus fees on the resulting quote amount. `cost` sums both legs in quote units. `--fee-bps` sets the assumed fee for each leg, defaulting to 6 for IOC and 2 for post-only. The Hyperliquid allowance is additional.
- `aprPickupPct` is the difference in signed funding APR. `netAprPickupPct` deducts the one-time cost as a percentage of rounded source notional over one year. `paybackHours` divides cost by incremental hourly funding on that notional.
- IOC limits reach the last level needed. Post-only limits join the same-side best price and the cost estimate still assumes crossing the book. A post-only order can rest indefinitely. Insufficient depth, minimum sizes, limits or a nonpositive net pickup can produce `skip`.

The model treats USD, USDC and USDT at parity and holds funding rates constant. Account fee tiers, changes in basis, collateral transfers, borrow costs and future price movements are outside the estimate. No funds are transferred between venues.

## Rotate and recover

Preview a bounded rotation with a unique idempotency key.

```sh
npx funding-rate-rotator rotate --symbol BTC --from binance --to bybit \
  --side short --notional 1000 --mode ioc --max-notional 1100 \
  --max-slippage-bps 10 --max-payback-hours 72 --min-apr-pickup 2 \
  --allow-exchanges binance,bybit --allow-symbols BTC \
  --journal rotations.jsonl --idempotency-key preview-001

npx funding-rate-rotator status --journal rotations.jsonl --idempotency-key preview-001
```

| Option                | Default in simulation | Meaning                                                                       |
| --------------------- | --------------------- | ----------------------------------------------------------------------------- |
| `--mode`              | `ioc`                 | `ioc` or `post-only`                                                          |
| `--max-notional`      | 10000                 | Caps the request and each leg at mark, book VWAP and limit                    |
| `--max-slippage-bps`  | 25                    | Maximum absolute limit-price distance from the local midpoint in basis points |
| `--max-payback-hours` | 168                   | Longest acceptable breakeven time                                             |
| `--min-apr-pickup`    | 0                     | Minimum net annual pickup in percentage points                                |
| `--allow-exchanges`   | all                   | Permitted sources and destinations                                            |
| `--allow-symbols`     | requested base        | Permitted base assets                                                         |

**Live orders** require both `--live --confirm-live`. For a live rotation supply a new `--idempotency-key`, explicit `--from`, `--side`, `--notional`, all three `--max-*` options and both allowlists. Omit `--auto`. The library requires literal `dryRun: false` and `confirmLive: true`. Each rotation scans again before deciding. Check position direction, available collateral and account mode on both venues first. Use one-way positions. OKX, HTX and Bitget orders select cross margin. HTX and KuCoin request 1× leverage. The close is reduce-only.

Provide credentials through the process environment only. Use uppercase CLI names as prefixes, for example `BINANCE_API_KEY` and `BINANCE_API_SECRET`. Keep SDK tracing disabled.

- All except Hyperliquid use `<VENUE>_API_KEY` and `<VENUE>_API_SECRET`. Coinbase takes the CDP key name and signing key.
- KuCoin, OKX and Bitget also require `<VENUE>_API_PASSPHRASE`.
- Hyperliquid uses `HYPERLIQUID_PRIVATE_KEY` and `HYPERLIQUID_ACCOUNT_ADDRESS`. Use the master account address with an API wallet.

### Interrupted and resting orders

Keep the same private journal and account configuration across restarts. The default file is `funding-rotator.jsonl`. A writer lock protects a synced, atomically replaced JSONL file. A crashed writer's lock can take 30 seconds to expire. Reusing a recorded key returns its history without resubmitting. Simulations also consume keys. A skipped plan sends no order and reserves no key.

`status` reads local history. A `submitting` or `unknown` entry can mean an exchange received an order before the ID was saved. Reconcile such orders directly on the venue before taking further action. A missing or damaged history must be reconciled before resuming.

The second order requires confirmation of the entire planned close. After three inconclusive fill checks or a query error, the run stops with `review` and exits 1. Partial fills and a failed reopen can leave exposure different from the requested position. There is no automatic rollback or later reopen. An accepted order can still fill after the run ends.

```sh
npx funding-rate-rotator status --journal rotations.jsonl
npx funding-rate-rotator cancel --journal rotations.jsonl --idempotency-key rotation-001
```

This previews cancellation for a tracked, unresolved live order. The CLI takes the venue, symbol and order ID from the journal. Both live flags are required to submit the cancellation. `cancel-requested` records acknowledgement. Verify the final fill and cancellation state on the venue.

## ESM library

```js
import { scan, plan, rotate, status, cancel } from "funding-rate-rotator";

const { markets, unavailable } = await scan({ symbols: ["BTC", "ETH"] });
const options = {
  base: "BTC",
  from: "binance",
  side: "short",
  notional: "1000",
  maxPaybackHours: "72",
};
console.log(plan(markets, options), unavailable);
const result = await rotate({ ...options, journal: "rotations.jsonl" });
console.log(await status("rotations.jsonl", result.key));

// For a tracked unresolved live order, preview cancellation with
// await cancel({ journal: "rotations.jsonl", idempotencyKey: "rotation-001" });
```

Use strings for exact decimal inputs. Output amounts and rates are decimal strings. The library uses decimal.js and checks numeric conversions where an SDK requires a JavaScript number.

## Development and verification

```sh
git clone https://github.com/LostInSpacexoxo/funding-rate-rotator.git
cd funding-rate-rotator
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
node dist/cli.js --help
```

The offline tests route real SDKs to local HTTP fixtures with ephemeral signing material. They check public data, IOC and post-only attribution, fills, cancellation and recovery. Package verification packs the project, installs it in a temporary directory with `--ignore-scripts` and checks CLI help and ESM imports.

```sh
npm run test:live
# Opt in only when public exchange access is intended
FUNDING_ROTATOR_LIVE_DATA=1 npm run test:live
```

The first command exits 2 when the variable is unset. The opt-in smoke test scans BTC on all ten venues without keys and exits 1 if any venue is unavailable.

## Verified live output

Sample keyless runs on 2026-12-26 (UTC):

```sh
FUNDING_ROTATOR_LIVE_DATA=1 npm run test:live
# {"available":["gateio","kucoin","coinbase","hyperliquid","kraken","htx","binance","bybit","okx","bitget"],"unavailable":[]}

node dist/cli.js plan --symbol BTC --auto --side short --notional 1000 --min-apr-pickup 0 --max-payback-hours 5000
```

```json
{
  "action": "rotate",
  "close": {
    "exchange": "htx",
    "symbol": "BTC-USDT",
    "side": "buy",
    "mode": "ioc",
    "reduceOnly": true,
    "quantity": "20",
    "baseSize": "0.02",
    "price": "49981.1",
    "vwap": "49981.1",
    "fee": "0.5997732"
  },
  "open": {
    "exchange": "kucoin",
    "symbol": "XBTUSDTM",
    "side": "sell",
    "mode": "ioc",
    "reduceOnly": false,
    "quantity": "20",
    "baseSize": "0.02",
    "price": "50032.7",
    "vwap": "50032.7",
    "fee": "0.6003924"
  },
  "cost": "1.2021656",
  "notional": "999.64",
  "aprPickupPct": "19.332007865603622",
  "netAprPickupPct": "19.211748012056344980272898243367612340442559321356",
  "paybackHours": "54.493890360376851715205941031396319328257568751957",
  "unavailable": []
}
```

Dry-run rotation (`node dist/cli.js rotate --symbol BTC --auto --side short --notional 1000 --min-apr-pickup 0 --max-payback-hours 5000 --journal rotations.jsonl`) simulated both legs (`htx` close `0.019 BTC` @ `50007`, `kucoin` open `0.019 BTC` @ `50065.1`, `outcome: "simulated"`, `dryRun: true`) with zero private API calls.

## Siebly SDKs

- `gateio-api`: [npm](https://www.npmjs.com/package/gateio-api) · [GitHub](https://github.com/sieblyio/gateio-api)
- `kucoin-api`: [npm](https://www.npmjs.com/package/kucoin-api) · [GitHub](https://github.com/sieblyio/kucoin-api)
- `coinbase-api`: [npm](https://www.npmjs.com/package/coinbase-api) · [GitHub](https://github.com/sieblyio/coinbase-api)
- `@siebly/hyperliquid-api`: [npm](https://www.npmjs.com/package/@siebly/hyperliquid-api) · [GitHub](https://github.com/sieblyio/hyperliquid-api)
- `@siebly/kraken-api`: [npm](https://www.npmjs.com/package/@siebly/kraken-api) · [GitHub](https://github.com/sieblyio/kraken-api)
- `@siebly/htx-api`: [npm](https://www.npmjs.com/package/@siebly/htx-api) · [GitHub](https://github.com/sieblyio/htx-api)
- `binance`: [npm](https://www.npmjs.com/package/binance) · [GitHub](https://github.com/sieblyio/binance)
- `bybit-api`: [npm](https://www.npmjs.com/package/bybit-api) · [GitHub](https://github.com/sieblyio/bybit-api)
- `okx-api`: [npm](https://www.npmjs.com/package/okx-api) · [GitHub](https://github.com/sieblyio/okx-api)
- `bitget-api`: [npm](https://www.npmjs.com/package/bitget-api) · [GitHub](https://github.com/sieblyio/bitget-api)

MIT
