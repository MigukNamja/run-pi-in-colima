import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "..");
const HAND_NAMED = ["herdr/herdr-working.mjs", "herdr/herdr-ladder.mjs", "tui.mts", "pipatch.mjs"];

const realNames = () => {
  const r = spawnSync("bash", ["-c", `source "${LIB}/slice/shipmanifest.sh" && shipmanifest_rendered_entries`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split("\n");
};

const renderedBy = (names) => {
  const dir = mkdtempSync(join(tmpdir(), "render-"));
  try {
    const script = `
set -u
cd "${dir}"
SCRIPT_DIR="${LIB}"
source "${LIB}/slice/shipmanifest.sh"
shipmanifest_rendered_entries() { printf '%s\\n' ${names.map((n) => `'${n}'`).join(" ")}; }
render_template() { mkdir -p "\${1%/*}"; printf '%s\\n' "$1" >> "${dir}/rendered.log"; : > "$1"; }
shipmanifest_write_shared_reexport() { printf '%s\\n' "$1" >> "${dir}/rendered.log"; mkdir -p "\${1%/*}"; printf 'export * from "%s";\\n' "$(shipmanifest_shared_reexport "$2")" > "$1"; }
die() { printf 'die: %s\\n' "$*" >&2; exit 1; }
info() { :; }
PK_REQUIRED_LIST=""; MODEL_REF=m; THINKING=t; IMAGE=i
seam_tui_render_values() { :; }
mkdir -p .sandcastle
source "${LIB}/slice/tuirender.sh"
source "${LIB}/slice/interactiveslicelib/renderherdr.sh"
interactiveslice_render_herdr
`;
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(join(dir, "rendered.log"), "utf8").trim().split("\n").map((p) => p.replace(/^\.sandcastle\//, ""));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const uncovered = (names, rendered) => names.filter((n) => !rendered.includes(n) && !HAND_NAMED.includes(n));

test("#704: the renderers take their names from the authority — a matching addition renders, a non-matching one fails coverage", () => {
  const real = realNames();
  assert.equal(real.length, 28);
  const names = [...real, "herdr-broker/herdr-broker-fake.mjs", "zzz-unmapped.mjs"];
  const rendered = renderedBy(names);
  assert.ok(rendered.includes("herdr-broker/herdr-broker-fake.mjs"), "a module matching a selector is rendered");
  assert.ok(!rendered.includes("zzz-unmapped.mjs"), "a name matching no selector is not rendered");
  for (const n of real.filter((x) => x !== "pipatch.mjs")) {
    assert.equal(rendered.filter((r) => r === n).length, 1, `${n} rendered exactly once`);
  }
  assert.deepEqual(uncovered(names, rendered), ["zzz-unmapped.mjs"], "only the unmapped name fails the coverage assertion");
  assert.deepEqual(uncovered(real, renderedBy(real)), [], "every real name is rendered or intentionally hand-named");
});

const importsOf = (text) => {
  const map = new Map();
  for (const m of text.matchAll(/^import \{([^}]*)\} from "(node:[^"]+)";$/gm)) {
    const set = map.get(m[2]) ?? new Set();
    for (const b of m[1].split(",").map((s) => s.trim()).filter(Boolean)) set.add(b);
    map.set(m[2], set);
  }
  return Object.fromEntries([...map].sort().map(([k, v]) => [k, [...v].sort()]));
};

test("#704: the pipatch import header equals the merge of the three parts' imports", () => {
  const src = readFileSync(join(LIB, "slice", "pipatchrender.sh"), "utf8");
  const header = src.split("\n").filter((l) => /^\s*'import /.test(l)).map((l) => l.trim().replace(/^'|'.*$/g, "")).join("\n");
  const parts = ["shared", "verify", "cli"].map((p) => readFileSync(join(LIB, "..", "..", "tui-run", "src", `pipatch-${p}.mjs`), "utf8")).join("\n");
  assert.deepEqual(importsOf(header), importsOf(parts));
});
