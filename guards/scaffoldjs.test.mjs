
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { repoFiles, unaccounted } from "../harness/lib/repofiles.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const GUARD_DELETES = ["GREENPT_API_KEY", "TENSORX_API_KEY", "GH_TOKEN"]
  .map((k) => `delete process.env.${k};`)
  .join("\n");

function render(tpl, values = []) {
  const r = spawnSync(
    "bash",
    [
      "-c",
      `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "seamcontract.sh"))} && render_template "$1" "$2" "\${@:3}" $(seam_tui_render_values)`,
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
  assert.ok(file.endsWith(`.${ext}`), `the payload must be checked at its real extension (.${ext})`);
  return spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
}

const BROKER_MODULES = [
  "herdr-broker/herdr-broker.mjs",
  "herdr-broker/herdr-broker-auth.mjs",
  "herdr-broker/herdr-broker-connection.mjs",
  "herdr-broker/herdr-broker-context.mjs",
  "herdr-broker/herdr-broker-inspect.mjs",
  "herdr-broker/herdr-broker-listen.mjs",
  "herdr-broker/herdr-broker-pause.mjs",
  "herdr-broker/herdr-broker-report.mjs",
  "herdr-broker/herdr-broker-request.mjs",
  "herdr-broker/herdr-broker-resume.mjs",
  "herdr-broker/herdr-broker-session-meta.mjs",
  "herdr-broker/herdr-broker-upstream.mjs",
  "herdr-broker/herdr-broker-watchdog.mjs",
  "herdr-broker/herdr-broker-wire.mjs",
];

const PAYLOADS = [
  ...BROKER_MODULES.map((name) => ({ path: `herdr/src/${name}`, out: name, ext: "mjs", values: [] })),
  ...["herdr/herdr-ladder-channel.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-wire.mjs"].map((name) => ({ path: `herdr/src/${name}`, out: name, ext: "mjs", values: [] })),
  { path: "herdr/src/herdr/herdr-ladder.mjs", out: "herdr/herdr-ladder.mjs", ext: "mjs", values: [] },
  { path: "herdr/src/herdr/herdr-working.mjs", out: "herdr/herdr-working.mjs", ext: "mjs", values: [] },
  {
    path: "tui-run/src/tui.mts.tpl",
    out: "tui.mts",
    ext: "mts",
    values: [`MODEL_REF=${MODEL_REF}`, `THINKING=${THINKING}`, `IMAGE=${IMAGE}`, `GUARD_DELETES=${GUARD_DELETES}`],
  },
];

for (const { path, out, ext, values } of PAYLOADS) {
  test(`#132: ${path} renders to syntactically valid ${ext} (node --check)`, () => {
    const rendered = render(resolve(ROOT, ...path.split("/")), values);
    assert.ok(!rendered.includes("__"), `${path}: no surviving placeholder may remain in the rendered bytes`);
    const dir = mkdtempSync(join(tmpdir(), "scaffoldjs-"));
    try {
      const dst = join(dir, out.split("/").pop());
      assert.ok(dst.endsWith(`.${ext}`));
      writeFileSync(dst, rendered);
      const r = nodeCheck(dst, ext);
      assert.equal(r.status, 0, `${path} must parse cleanly: ${r.stderr}`);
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

test("#400: the payload's navigator doc names exactly the extension set — no undocumented joins, no stale rows, staged or not (#679)", () => {
  const doc = readFileSync(resolve(ROOT, "docs", "architecture", "scaffold-payload.md"), "utf8");
  const tracked = repoFiles([".sandcastle/.pi/extensions"], ROOT);
  assert.ok(tracked.length > 0, "the extension scan must find files — the payload set may not be empty");
  for (const f of tracked) {
    assert.ok(
      doc.includes(f),
      `${f}: a new extension cannot join the payload undocumented — name it in docs/architecture/scaffold-payload.md${unaccounted([f])}`,
    );
  }
  const named = [
    ...new Set(
      [...doc.matchAll(/\.sandcastle\/\.pi\/extensions\/[\w.-]+(?:\/[\w.-]+)*/g)]
        .filter((m) => doc[m.index + m[0].length] !== "/")
        .map((m) => m[0]),
    ),
  ];
  const stale = named.filter((n) => !tracked.includes(n));
  assert.deepEqual(
    stale,
    [],
    `docs/architecture/scaffold-payload.md names paths that are not tracked: ${stale.join(", ")} — remove the stale row(s)`,
  );
});

test("#132: canary — node's type-stripping check path (tui.mts rides it)", () => {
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
