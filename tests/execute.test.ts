import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runRotation, runCancel } from "../src/execute.js";
import { status, cancel, rotate, type Exchange } from "../src/index.js";
import type { Trader } from "../src/orders.js";
import { markets, opts } from "./sample.js";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "rotator-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = join(dir, "journal.jsonl");
  const live = {
    ...opts,
    journal,
    idempotencyKey: "rotation-1",
    dryRun: false,
    confirmLive: true,
    allowExchanges: ["binance", "bybit"] as Exchange[],
    allowSymbols: ["BTC"],
    maxNotional: "300",
  };
  const calls: string[] = [];
  const client: Trader = {
    async submit(leg) {
      calls.push(leg.exchange);
      return { id: leg.reduceOnly ? "1" : "2", filled: true };
    },
    async filled() {
      throw new Error("inconclusive");
    },
    async cancel(symbol, id) {
      calls.push(symbol, id);
      return true;
    },
  };
  const read = async () => ({ markets, unavailable: [] });
  return { live, journal, calls, client, read };
}
test("dry by default and nonliteral false never starts a private client", async (t) => {
  const { live, read } = await setup(t);
  for (const dryRun of [undefined, true, "false", null, 0]) {
    const r = await runRotation(
      { ...live, idempotencyKey: String(dryRun), dryRun: dryRun as boolean },
      read,
      () => assert.fail(),
    );
    assert.equal(r.outcome, "simulated");
    assert.deepEqual(
      r.events.map((e) => e.state),
      ["simulated", "simulated"],
    );
  }
  await assert.rejects(cancel(live), /No tracked/);
  for (const k of [
    "idempotencyKey",
    "allowSymbols",
    "allowExchanges",
    "maxNotional",
    "maxSlippageBps",
    "maxPaybackHours",
    "confirmLive",
    "from",
  ]) {
    await assert.rejects(rotate({ ...live, [k]: undefined }));
  }
  const skipped = await rotate({ ...live, allowSymbols: ["ETH"] });
  assert.equal(skipped.outcome, "skip");
});
test("write-ahead intent, full close before open, restart replay", async (t) => {
  const { live, read, calls, client, journal } = await setup(t);
  const submit = client.submit;
  client.submit = async (leg) => {
    const rows = await status(journal);
    assert.equal(rows.at(-1)?.state, "submitting");
    if (!leg.reduceOnly) assert.equal(rows.at(-2)?.state, "filled");
    return submit(leg);
  };
  assert.equal((await runRotation(live, read, () => client)).outcome, "filled");
  assert.deepEqual(calls, ["binance", "bybit"]);
  assert.equal((await rotate(live)).outcome, "replay");
  await assert.rejects(cancel(live), /No tracked/);
  assert.equal((await status(journal)).length, 6);
});
test("unconfirmed close never reopens and only the recorded ID can be cancelled", async (t) => {
  const { live, read, calls, client } = await setup(t);
  client.submit = async (leg) => {
    calls.push(leg.exchange);
    return { id: "123" };
  };
  const r = await runRotation(live, read, () => client);
  assert.equal(r.outcome, "review");
  assert.deepEqual(calls, ["binance"]);
  assert.equal(
    (await cancel({ ...live, dryRun: undefined })).outcome,
    "would-cancel",
  );
  await assert.rejects(
    cancel({ ...live, idempotencyKey: "untracked" }),
    /No tracked/,
  );
  assert.equal(
    (
      await runCancel(live, (exchange) => {
        assert.equal(exchange, "binance");
        return client;
      })
    ).outcome,
    "cancel-requested",
  );
  assert.deepEqual(calls, ["binance", "BTCUSDT", "123"]);
  await assert.rejects(cancel(live), /No tracked/);
});
test("ambiguous error is redacted, interrupted submission cannot be retried", async (t) => {
  const { live, read, client, journal } = await setup(t);
  client.submit = async () => {
    throw new Error("private-error-detail");
  };
  const r = await runRotation(live, read, () => client);
  assert.equal(r.events.at(-1)?.state, "unknown");
  assert.doesNotMatch(await readFile(journal, "utf8"), /private-error-detail/);
  await writeFile(journal, JSON.stringify(r.events[0]) + "\n");
  assert.equal((await rotate(live)).outcome, "replay");
  await assert.rejects(cancel(live), /No tracked/);
  await writeFile(journal, "{");
  await assert.rejects(rotate(live), /Damaged/);
});
test("concurrent rotations cannot both submit", async (t) => {
  const { live, read, client, calls } = await setup(t);
  const run = () => runRotation(live, read, () => client);
  const outcomes = await Promise.allSettled([run(), run()]);
  assert.equal(
    outcomes.filter(
      (o) => o.status === "fulfilled" && o.value.outcome === "filled",
    ).length,
    1,
  );
  assert.equal(calls.length, 2);
});
test("CLI refuses missing consent and warns before any live Hyperliquid action", () => {
  for (const args of [
    ["--live"],
    ["--confirm-live"],
    ["--live", "--confirm-live"],
  ]) {
    const p = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/cli.ts",
        "rotate",
        "--symbol",
        "BTC",
        "--from",
        "hyperliquid",
        "--side",
        "short",
        "--notional",
        "100",
        ...args,
      ],
      { encoding: "utf8" },
    );
    assert.equal(p.status, 1);
    if (args.includes("--live"))
      assert.match(p.stderr, /SIEBLY.*0\.1% builder-fee approval/);
    if (args.length === 1) assert.match(p.stderr, /--live --confirm-live/);
  }
});

test("an order ID without a matching journal intent cannot authorize cancellation", async (t) => {
  const { live, read, client, journal } = await setup(t);
  const r = await runRotation(live, read, () => client);
  await writeFile(journal, JSON.stringify(r.events[1]) + "\n");
  await assert.rejects(
    runCancel(live, () => client),
    /Damaged/,
  );
});
