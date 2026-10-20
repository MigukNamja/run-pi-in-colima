// The scaffold-JavaScript syntax gate (#132, decision #105). Every payload
// template the scaffold renders is JavaScript that must PARSE — today a
// syntax error surfaces only when a runtime suite imports it (broker/ladder/
// working) or never (tui.mts — no runtime suite; piconfig only greps it).
// This suite renders each payload template via the stable render_template
// contract with canonical sample values — offline fixtures, the same
// documented pattern the herdr* runtime suites use; __GUARD_DELETES__
// receives its REAL guard statements — then runs `node --check` on the
// rendered bytes at the payload's REAL extension.
//
// Bounds: syntax ONLY (no tsc, no type inference claims); runtime semantics
// stay with the herdr* suites; no template byte changes; no provision-time
// check in the installer.
//
// The canary pins node's type-stripping check path (tui.mts is a module with
// imports → the .mts check rides it): a node upgrade that changes it fails
// loudly here first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const RENDER = resolve(ROOT, "bin", "lib", "render.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

// The provisioning-time values as the herdr*/piconfig suites freeze them
// (the gate renders with canonical SAMPLES — the bytes need only be
// representative, valid JavaScript).
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
// The REAL guard statements the interactive-scaffold phase passes
// (bin/lib/interactiveslice.sh: one delete per derived provider key + GH_TOKEN).
const GUARD_DELETES = ["GREENPT_API_KEY", "TENSORX_API_KEY", "GH_TOKEN"]
  .map((k) => `delete process.env.${k};`)
  .join("\n");

function render(tpl, values = []) {
  const r = spawnSync(
    "bash",
    [
      "-c",
      `source ${JSON.stringify(RENDER)} && render_template "$1" "$2" "\${@:3}"`,
      "render_template",
      join(tmpdir(), `scaffoldjs-${Date.now()}-${Math.random().toString(36).slice(2)}`),
      tpl,
      ...values,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `render of ${tpl} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function nodeCheck(file, ext) {
  // The rendered bytes ride their REAL extension — the .mts payload must go
  // through node's module/type-stripping check path, not a .js rename.
  assert.ok(file.endsWith(`.${ext}`), `the payload must be checked at its real extension (.${ext})`);
  return spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
}

const PAYLOADS = [
  { tpl: "herdr-broker.mjs.tpl", ext: "mjs", values: [] },
  { tpl: "herdr-ladder.mjs.tpl", ext: "mjs", values: [] },
  { tpl: "herdr-working.mjs.tpl", ext: "mjs", values: [] },
  {
    tpl: "tui.mts.tpl",
    ext: "mts",
    values: [`MODEL_REF=${MODEL_REF}`, `THINKING=${THINKING}`, `IMAGE=${IMAGE}`, `GUARD_DELETES=${GUARD_DELETES}`],
  },
];

for (const { tpl, ext, values } of PAYLOADS) {
  test(`#132: ${tpl} renders to syntactically valid ${ext} (node --check)`, () => {
    const rendered = render(join(TPL_DIR, tpl), values);
    assert.ok(!rendered.includes("__"), `${tpl}: no surviving placeholder may remain in the rendered bytes`);
    const dir = mkdtempSync(join(tmpdir(), "scaffoldjs-"));
    try {
      const dst = join(dir, tpl.replace(/\.tpl$/, ""));
      assert.ok(dst.endsWith(`.${ext}`));
      writeFileSync(dst, rendered);
      const r = nodeCheck(dst, ext);
      assert.equal(r.status, 0, `${tpl} must parse cleanly: ${r.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("#132: a broken payload is caught by the gate (fail loud, not silent)", () => {
  const dir = mkdtempSync(join(tmpdir(), "scaffoldjs-"));
  try {
    const bad = join(dir, "broken.mjs");
    writeFileSync(bad, "const x = {;\n");
    const r = nodeCheck(bad, "mjs");
    assert.notEqual(r.status, 0, "node --check must refuse broken syntax — the gate's teeth");
    assert.match(r.stderr, /SyntaxError/, "the refusal must name the syntax error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#132: canary — node's type-stripping check path (tui.mts rides it)", () => {
  // Pins the path the .mts check takes: a module with imports + one erasable
  // annotation must pass node --check, and the runtime must report the
  // strip mode (#132: probed sound on node v22.23.3,
  // process.features.typescript === "strip"). A node upgrade that changes
  // either fails loudly here first — before any payload check is trusted.
  assert.equal(process.features.typescript, "strip", `node's typescript handling changed (got ${JSON.stringify(process.features.typescript)}) — re-probe the .mts check path before trusting this gate`);
  const dir = mkdtempSync(join(tmpdir(), "scaffoldjs-"));
  try {
    const canary = join(dir, "canary.mts");
    writeFileSync(canary, [
      'import { readFileSync } from "node:fs";',
      'const noted: string = readFileSync("/dev/null", "utf8");',
      "export { noted };",
      "",
    ].join("\n"));
    const r = nodeCheck(canary, "mts");
    assert.equal(r.status, 0, `the annotated canary must pass node --check: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
