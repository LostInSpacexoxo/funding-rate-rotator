import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { clients } from "./clients.js";
import { check, RotatorError, disclosure, type Exchange } from "./model.js";
import { trader, type Trader } from "./orders.js";
import { plan, limits, type Leg, type PlanOptions, type Plan } from "./plan.js";
import { scan, type ScanOptions, type ScanResult } from "./scan.js";
import {
  transaction,
  validKey,
  type Event,
  type RecordEvent,
} from "./journal.js";

interface Execution {
  journal?: string;
  dryRun?: boolean;
  confirmLive?: boolean;
}
export interface RotateOptions extends PlanOptions, Execution {
  idempotencyKey?: string;
}
export interface CancelOptions extends Execution {
  idempotencyKey: string;
}
export interface Result {
  key: string;
  dryRun: boolean;
  outcome:
    | "skip"
    | "simulated"
    | "filled"
    | "review"
    | "replay"
    | "cancel-requested"
    | "would-cancel";
  events: Event[];
  plan?: Plan;
  disclosure?: string;
}

type Connect = (exchange: Exchange) => Trader;
const connect: Connect = (exchange) => trader(clients(), exchange, process.env);
function confirmed(o: Execution) {
  if (o.dryRun !== false) return false;
  check(o.confirmLive === true, "Live confirmation required");
  return true;
}

async function submit(client: Trader, leg: Leg, record: RecordEvent) {
  await record("submitting", leg);
  let response;
  try {
    response = await client.submit(leg);
  } catch {
    await record("unknown", leg);
    return false;
  }
  const { id } = response;
  await record("accepted", leg, id);
  let filled = response.filled;
  for (let attempt = 0; !filled && attempt < 3; attempt++) {
    if (attempt) await delay(400);
    try {
      filled = await client.filled(leg, id);
    } catch {
      break;
    }
  }
  await record(filled ? "filled" : "unconfirmed", leg, id);
  return filled;
}

// Internal dependencies allow deterministic execution tests without network access.
export async function runRotation(
  o: RotateOptions,
  read: (options: ScanOptions) => Promise<ScanResult>,
  create: Connect,
): Promise<Result> {
  const live = confirmed(o);
  if (live) {
    validKey(o.idempotencyKey);
    check(
      o.from &&
        !o.auto &&
        o.allowExchanges &&
        o.allowSymbols &&
        o.maxNotional != null &&
        o.maxSlippageBps != null &&
        o.maxPaybackHours != null,
      "Live rotation requires explicit source, allowlists and risk limits",
    );
  }
  const l = limits(o);
  const key = o.idempotencyKey ?? randomUUID();
  return transaction<Result>(o.journal, key, async (events, record) => {
    const base = {
      key,
      dryRun: !live,
      events,
      disclosure:
        live && l.allowed.includes("hyperliquid") ? disclosure : undefined,
    };
    if (events.length) return { ...base, outcome: "replay" };
    const exchanges = o.to && o.from ? [o.from, o.to] : l.allowed;
    const markets = l.permitted
      ? (await read({ symbols: [o.base], exchanges })).markets
      : [];
    const p = plan(markets, o);
    const result = { ...base, plan: p };
    if (p.action === "skip") return { ...result, outcome: "skip" };
    if (!live) {
      await record("simulated", p.close);
      await record("simulated", p.open);
      return { ...result, outcome: "simulated" };
    }
    // Validate both credential sets before risking a close.
    let exit: Trader, entry: Trader;
    try {
      exit = create(p.close.exchange);
      entry = create(p.open.exchange);
    } catch {
      throw new RotatorError(
        "Cannot initialize both trading clients. Check credentials and disable tracing.",
      );
    }
    if (!(await submit(exit, p.close, record)))
      return { ...result, outcome: "review" };
    const opened = await submit(entry, p.open, record);
    return { ...result, outcome: opened ? "filled" : "review" };
  });
}

export function rotate(options: RotateOptions) {
  return runRotation(structuredCloneOptions(options), scan, connect);
}

// Snapshot mutable arrays before the first await. Decimal inputs are immutable.
function structuredCloneOptions(o: RotateOptions): RotateOptions {
  return {
    ...o,
    allowExchanges: o.allowExchanges && [...o.allowExchanges],
    allowSymbols: o.allowSymbols && [...o.allowSymbols],
  };
}

export async function runCancel(
  o: CancelOptions,
  create: Connect,
): Promise<Result> {
  const live = confirmed(o),
    key = o.idempotencyKey;
  return transaction<Result>(o.journal, key, async (events, record) => {
    const last = events.at(-1);
    check(
      last?.orderId &&
        ["accepted", "unconfirmed", "cancelling", "cancel-unknown"].includes(
          last.state,
        ),
      "No tracked cancellable order",
    );
    const { leg, orderId } = last;
    const result = {
      events,
      key,
      dryRun: !live,
      disclosure:
        live && leg.exchange === "hyperliquid" ? disclosure : undefined,
    };
    if (!live) return { ...result, outcome: "would-cancel" };
    let client;
    try {
      client = create(leg.exchange);
    } catch {
      throw new RotatorError("Cannot initialize trading client");
    }
    await record("cancelling", leg, orderId);
    const accepted = await client
      .cancel(leg.symbol, orderId)
      .catch(() => false);
    await record(
      accepted ? "cancel-requested" : "cancel-unknown",
      leg,
      orderId,
    );
    return { ...result, outcome: accepted ? "cancel-requested" : "review" };
  });
}
export function cancel(options: CancelOptions) {
  return runCancel(options, connect);
}
