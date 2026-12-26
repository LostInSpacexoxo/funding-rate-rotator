import { randomUUID } from "node:crypto";
import { mkdir, readFile, open, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { check, RotatorError, exchanges } from "./model.js";
import type { Leg } from "./plan.js";

export const defaultJournal = "funding-rotator.jsonl";
export type State =
  | "simulated"
  | "submitting"
  | "unknown"
  | "accepted"
  | "filled"
  | "unconfirmed"
  | "cancelling"
  | "cancel-requested"
  | "cancel-unknown";
export interface Event {
  key: string;
  at: string;
  state: State;
  leg: Leg;
  orderId?: string;
}
export function validKey(key: unknown): asserts key is string {
  check(
    typeof key === "string" && /^[a-zA-Z0-9._-]{1,96}$/.test(key),
    "Invalid idempotency key",
  );
}

export async function status(
  journal = defaultJournal,
  key?: string,
): Promise<Event[]> {
  if (key !== undefined) validKey(key);
  let text: string;
  try {
    text = await readFile(journal, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new RotatorError("Cannot read journal");
  }
  const rows: Event[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e: Event = JSON.parse(line);
      validKey(e.key);
      check(
        exchanges.includes(e.leg.exchange) &&
          /^[A-Z0-9_-]+$/.test(e.leg.symbol) &&
          typeof e.leg.reduceOnly === "boolean",
      );
      check(
        !("orderId" in e) ||
          (typeof e.orderId === "string" &&
            /^[A-Za-z0-9._:-]{1,128}$/.test(e.orderId)),
      );
      if (!key || key === e.key) rows.push(e);
    } catch {
      throw new RotatorError("Damaged journal. Reconcile before trading.");
    }
  }
  return rows;
}

// A same-directory replacement keeps readers on the last complete snapshot.
async function replace(path: string, rows: Event[]) {
  const temporary = path + "." + randomUUID();
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(
        rows.map((row) => JSON.stringify(row) + "\n").join(""),
      );
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const directory = await open(dirname(path), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export type RecordEvent = (
  state: State,
  leg: Leg,
  id?: string,
) => Promise<void>;
export async function transaction<T>(
  journal: string | undefined,
  key: string,
  run: (history: Event[], record: RecordEvent) => Promise<T>,
) {
  validKey(key);
  const path = resolve(journal ?? defaultJournal);
  await mkdir(dirname(path), { recursive: true });
  const release = await lockfile.lock(path, { realpath: false, stale: 30000 });
  try {
    const rows = await status(path);
    const history = rows.filter((row) => row.key === key);
    const record: RecordEvent = async (state, leg, orderId) => {
      const row = { key, at: new Date().toISOString(), state, leg, orderId };
      rows.push(row);
      await replace(path, rows);
      history.push(row);
    };
    return await run(history, record);
  } finally {
    await release();
  }
}
