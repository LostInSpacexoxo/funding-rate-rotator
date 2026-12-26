import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const cwd = mkdtempSync(join(tmpdir(), "rotator-package-"));
const options = { cwd, encoding: "utf8" };
try {
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ name: "package-smoke", private: true, type: "module" }),
  );
  execFileSync("npm", ["pack", "--pack-destination", cwd], {
    stdio: "inherit",
  });
  execFileSync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-save",
      join(cwd, "funding-rate-rotator-0.1.0.tgz"),
    ],
    { cwd, stdio: "inherit" },
  );
  const help = execFileSync(
    join(cwd, "node_modules", ".bin", "funding-rate-rotator"),
    ["--help"],
    options,
  );
  for (const name of ["scan", "plan", "rotate", "status", "cancel"])
    assert.ok(help.includes(name));
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import * as lib from 'funding-rate-rotator'
 import assert from 'node:assert/strict'
 for (const name of ['scan','plan','rotate','status','cancel'])assert.equal(typeof lib[name],'function')
 assert.equal(lib.exchanges.length,10)
 assert.deepEqual(await lib.status(),[])
 `,
    ],
    options,
  );
  console.log("Packed CLI and ESM exports passed.");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
