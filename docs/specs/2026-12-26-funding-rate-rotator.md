# Funding rate rotator v0.1.0

## Goal

Ship an ESM library and CLI for comparing linear perpetual funding and moving an existing position across the ten requested Siebly SDKs.

## Decisions

- Use SDK clients for all exchange operations and preserve native attribution. Disclose Hyperliquid referral and builder fees.
- Normalize rates, contract quantities and book levels with decimal.js. Compare same-base positions, account for both legs and skip unprofitable or unsafe switches.
- Default to simulation. Require explicit live consent and risk limits. Journal intent before submission and require confirmed full close before reopening. Avoid automatic retries on ambiguous writes.
- Keep exchange tests offline, with a separate opt-in public data smoke test.

## Acceptance criteria

Keyless scan and plan, bounded IOC and post-only rotation, crash-recoverable status and tracked cancellation work through CLI and library. Packed installs expose types, ESM and CLI help. No credentials in output or journal.

## Test plan

Exercise all ten real SDKs with loopback market and signed order fixtures. Test funding normalization, rounding, costs, thresholds, live gates, recovery and cancellation. Run typecheck, build, Prettier, offline tests, unset live gate (exit 2) and package verification. No production calls.
