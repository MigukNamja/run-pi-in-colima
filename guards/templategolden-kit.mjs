import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "render.sh");

export const TPL_DIR = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl");
export const FIXTURES = resolve(import.meta.dirname, "..", "harness", "fixtures", "templates");
export const LIVE = resolve(import.meta.dirname, "..", ".sandcastle");
export const HERDR_SRC = resolve(import.meta.dirname, "..", "herdr", "src");
export const TUI_RUN_SRC = resolve(import.meta.dirname, "..", "tui-run", "src");
export const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";

export function renderGolden(tpl, values = []) {
  assert(typeof tpl === "string", `render was handed a ${typeof tpl} template path, and the render command would splice it in as text`);
  const dir = mkdtempSync(join(tmpdir(), "golden-"));
  const dst = join(dir, "rendered");
  const r = spawnSync(
    "bash",
    [
      "-c",
      `source ${JSON.stringify(RENDER)} && render_template ${JSON.stringify(dst)} ${JSON.stringify(tpl)} "$@"`,
      "render_template",
      ...values,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `render of ${tpl} failed: ${r.stderr}`);
  const bytes = readFileSync(dst);
  assert(bytes instanceof Uint8Array, `render of ${tpl} produced ${bytes}, and the caller compares those bytes against a golden`);
  return { bytes, dir };
}

export function discard(dir) {
  assert(typeof dir === "string" && dir.length > 0, `discard was asked to remove ${JSON.stringify(dir)}, and rmSync of an empty path resolves to the process's working directory — the suite would delete the tree it is running in`);
  rmSync(dir, { recursive: true, force: true });
  assert(!existsSync(dir), `discard removed ${JSON.stringify(dir)} and it is still there — a golden render left behind would be compared against a stale copy`);
}

export function goldenBytes(name) {
  assert(typeof name === "string", `goldenBytes was asked for a ${typeof name} fixture name`);
  const bytes = readFileSync(join(FIXTURES, name.split("/").pop()));
  assert(bytes.byteLength > 0, `the frozen golden ${name} is empty, so a render compared against it would match anything`);
  return bytes;
}

export function seamValues(kind) {
  assert(typeof kind === "string", `seamValues was asked for a ${typeof kind} seam name`);
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "seamcontract.sh"))} && ${kind}`],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `seamcontract probe failed: ${r.stderr}`);
  const values = r.stdout.split("\n").filter(Boolean);
  assert(values.length > 0, `seamcontract's ${kind} answered no values, so the render would run without its seam pins`);
  return values;
}
