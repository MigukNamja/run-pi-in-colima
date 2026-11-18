import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../../harness/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();
const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const EXTENSION = resolve(ROOT, ".pi", "extensions", "tail-floor.ts");

const FLOORED = [
  ["npm test 2>&1 | tail -3", "npm test 2>&1 | tail -n 40"],
  ["make | tail -1", "make | tail -n 40"],
  ["make | tail -n 5", "make | tail -n 40"],
  ["make | tail -n5  ", "make | tail -n 40"],
  ["x=$(date); make | tail -2", "x=$(date); make | tail -n 40"],
];

const UNTOUCHED = [
  "v=$(git log | tail -1)",
  "echo $(git log | tail -3)",
  "v=`git log | tail -1`",
  "git log | tail -1 | xargs echo",
  "git log | tail -60",
  "git log | tail -n 40",
  "git log | tail -n 100",
  "tail -3 file.txt",
  "git rev-parse HEAD",
];

function classify(commands) {
  const script = `
    const m = await import(${JSON.stringify(pathToFileURL(EXTENSION).href)});
    const out = process.argv.slice(1).map((c) => m.floorTail(c));
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, "--", ...commands],
    { encoding: "utf8", cwd: ROOT },
  );
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

test("floorTail floors output-bound tails and spares consumed values", tsxSkip, () => {
  const inputs = [...FLOORED.map(([c]) => c), ...UNTOUCHED];
  const out = classify(inputs);
  FLOORED.forEach(([cmd, want], i) => assert.equal(out[i], want, cmd));
  UNTOUCHED.forEach((cmd, i) => assert.equal(out[FLOORED.length + i], cmd, cmd));
});
