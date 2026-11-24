import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { readAllFiles } from "../harness/lib/readall.mjs"; import { MAP } from "../harness/lib/coveragemap-shell.mjs"; import { JS_MAP } from "../harness/lib/coveragemap-js.mjs";
import { repoFiles, unaccounted } from "../harness/lib/repofiles.mjs";
const ROOT = resolve(import.meta.dirname, "..");
const LIB = resolve(ROOT, "bin", "lib");
const BIN = resolve(ROOT, "bin");
const relOf = ({ owner }) => (owner.includes("/") ? `${owner}.test.mjs` : [...["bin/lib/test", "bin/lib/slice/tpl/test", "bin/lib/image/test", "bin/lib/image/test/imagebuild", "bin/test", ".github/scripts/test", "guards", "payload"], "test"].map((d) => `${d}/${owner}.test.mjs`).find((p) => existsSync(resolve(ROOT, p))) ?? `test/${owner}.test.mjs`);
test("#194 the map covers exactly the module surface — no drift, no silence", () => {
  const libFiles = readdirSync(LIB)
    .filter((f) => f !== "test" && f !== "image" && f !== "slice" && !f.startsWith("."))
    .concat(readdirSync(resolve(LIB, "image")).filter((f) => f !== "test" && !f.startsWith(".") && f !== "stampepoch").map((f) => `image/${f}`))
    .concat(readdirSync(resolve(LIB, "slice")).filter((f) => f !== "tpl" && !f.startsWith(".")).map((f) => `slice/${f}`))
    .sort()
    .map((f) => `bin/lib/${f}`);
  const entrypoints = readdirSync(BIN)
    .filter((f) => f.endsWith(".sh"))
    .sort()
    .map((f) => `bin/${f}`);
  const expected = [...libFiles, "bin/lib/slice/tpl", "comment-gate/src/nocomments.mjs", "comment-gate/src/nocomments", "scanners/src/ccnscan.py", "scanners/src/ccnscanlib", "scanners/src/graphscan.py", "scanners/src/graphscanlib", "scanners/src/prefixscan.py", "scanners/src/prefixscanlib", ...entrypoints, "push.config.sh"].sort();
  const mapped = Object.keys(MAP).sort();
  assert.deepEqual(
    mapped,
    expected,
    "the map must cover exactly bin/lib/* + bin/lib/slice/tpl + the comment gate's host-only folder (#422) + every bin/*.sh entrypoint + push.config.sh",
  );
});

test("#194 every entry's owner test file exists and references the module", () => {
  const entries = Object.entries(MAP);
  for (const [mod, entry] of entries) {
    assert.ok(existsSync(resolve(ROOT, relOf(entry))), `${mod}: owner ${entry.owner}.test.mjs must exist`);
  }
  const texts = readAllFiles(ROOT, [...new Set(entries.map(([, e]) => relOf(e)))]);
  for (const [mod, entry] of entries) {
    const bytes = texts.get(relOf(entry)).toString("utf8");
    const needle = /^(bin|scanners)\//.test(mod) ? mod.split("/").pop() : mod;
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner test/${entry.owner}.test.mjs must reference "${needle}" — a rename on either side must fail here`,
    );
  }
});

test("#317 the summary writer's tracer-blind copy is held in lockstep with the map's tracerBlind field", () => {
  const writer = readFileSync(resolve(ROOT, "harness", "lib", "bashcov.sh"), "utf8");
  const m = writer.match(/^TRACER_BLIND_FILES="(.*)"$/m);
  assert.ok(m, 'harness/lib/bashcov.sh must carry a machine-extractable TRACER_BLIND_FILES="..." line (the render-time copy)');
  const listed = m[1].trim().split(/\s+/).sort();
  const mapped = Object.keys(MAP).filter((mod) => MAP[mod].tracerBlind).sort();
  assert.deepEqual(
    listed,
    mapped,
    "the writer's render-time copy must equal the map's tracerBlind set exactly — add a module to both or neither",
  );
  for (const mod of mapped) {
    assert.match(MAP[mod].note, /tracer/, `${mod}: a tracerBlind entry's note must explain the distortion — the map is the per-module why`);
  }
});

test("#399 the navigator doc names exactly the mapped surface — every MAP key, no module the map does not know", () => {
  const doc = readFileSync(resolve(ROOT, "docs", "architecture", "host-tree.md"), "utf8");
  const named = new Set(
    [...doc.matchAll(/`([^`\n]+)`/g)]
      .map((m) => m[1])
      .filter((span) => !/\/test\/\S+\.test\.mjs$/.test(span))
      .filter((span) => /^bin\/\S+$/.test(span) || /^(comment-gate|scanners)\/\S+$/.test(span) || span === "push.config.sh")
      .map((span) => (span.startsWith("bin/lib/slice/tpl/") ? "bin/lib/slice/tpl" : span)),
  );
  assert.deepEqual(
    [...named].sort(),
    Object.keys(MAP).sort(),
    "docs/architecture/host-tree.md must name every MAP key (one row per module, full path in backticks) and no bin/ or comment-gate/ path that is not a MAP key — the navigator doc and the coverage census are one registry; add the row and the MAP entry in the same change",
  );
});

test("#194 no silent gaps: a non-direct entry must say why, and what would change it", () => {
  for (const [mod, entry] of Object.entries(MAP)) {
    if (entry.mode !== "direct") {
      assert.ok(
        typeof entry.note === "string" && entry.note.length >= 12,
        `${mod}: mode "${entry.mode}" requires a substantive note`,
      );
    }
    assert.ok(["direct", "indirect"].includes(entry.mode), `${mod}: unknown mode "${entry.mode}"`);
  }
});

test("#480 envcheck pairing: the owner suite drives the module — it sources the module and executes its gate functions, and the module answers a behaviour probe (not a name mention)", () => {
  const family = ["envcheck.test.mjs", "envcheck-helpers.mjs", ...readdirSync(join(ROOT, "bin", "lib", "test")).filter((f) => /^envcheck-.+\.test\.mjs$/.test(f)).sort()];
  const owner = family.map((f) => readFileSync(resolve(ROOT, "bin", "lib", "test", f), "utf8")).join("\n");
  assert.match(owner, /source "\$LIB" \|\| exit 9/, "the envcheck suite family must source the module under test — that execution channel is what the pairing claims (#667 split it into the entry + topic siblings over envcheck-helpers.mjs)");
  for (const fn of [
    "env_secret_problem",
    "env_check_forward_names",
    "env_refuse_proxy_provider_env_entries",
    "env_refuse_proxy_provider_forward_entries",
    "env_refuse_proxy_valued_nonprovider_entries",
    "env_assert_key_agreement",
    "normalize_env_value",
  ]) {
    assert.ok(owner.includes(fn), `the envcheck suite family must exercise ${fn} — a name mention alone does not pair the owner to the module`);
  }
  const dir = mkdtempSync(join(tmpdir(), "libcoveragemap-envcheck-"));
  const envf = join(dir, ".env");
  writeFileSync(envf, 'GH_TOKEN="va"l"\n');
  try {
    const probe = spawnSync(
      "bash",
      ["-c", 'source "$1" || exit 9\nprintf "%s\\n" "$(env_secret_problem "$2" MISSING_NAME)"\nprintf "%s\\n" "$(env_secret_problem "$2" GH_TOKEN)"\nnormalize_env_value \'  "quoted val"  \'', "probe", resolve(ROOT, "bin", "lib", "envcheck.sh"), envf],
      { encoding: "utf8" },
    );
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(
      probe.stdout.trim().split("\n"),
      ["missing", "quoted", "quoted val"],
      "sourcing bin/lib/envcheck.sh must yield observable behaviour (a classification verdict and a normalized value), not just a clean source",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("#476 the JS map covers exactly the JS surface — service sources, rendered twins, extension payload; a module with no owner fails here, staged or not (#679)", () => {
  const surface = repoFiles(
    [
      "afk-run/src/*.mjs",
      "credential-proxy/src/*.mjs", "credential-proxy/src/proxylifecycle/*.mjs",
      "herdr/src/*.mjs",
      "tui-run/src/*.mjs",
      "tui-run/src/*.tpl",
      "vmguard/src/*.mjs",
      "vito/orchestrator/src/*.mjs",
      "vito/orchestrator/spawn-one.mjs",
      "vito/back-end/src/*.mjs",
      ".sandcastle/*.mjs",
      "tui-run/src/tui-tailscale.mts", "tui-run/src/tui-launch.mts",
      ".sandcastle/.pi/extensions/*.ts",
      ".sandcastle/.pi/extensions/subagent/*.ts",
      ".sandcastle/.pi/extensions/advisor/*.ts",
    ],
    ROOT,
  );
  assert.deepEqual(
    Object.keys(JS_MAP).sort(),
    surface,
    `every .mjs/.mts/.ts production file needs a JS_MAP row — add the row (with its owner and how it is exercised) in the same change that adds the module; vito/front-end/** is vendored and excluded by design${unaccounted(surface.filter((p) => !(p in JS_MAP)))}`,
  );
});

test("#476 every JS entry's owner test exists and references the module (or its via name), and no entry is silent about how it is exercised", () => {
  const entries = Object.entries(JS_MAP);
  for (const [mod, entry] of entries) {
    assert.ok(existsSync(resolve(ROOT, relOf(entry))), `${mod}: owner ${entry.owner}.test.mjs must exist`);
  }
  const texts = readAllFiles(ROOT, [...new Set(entries.map(([, e]) => relOf(e)))]);
  for (const [mod, entry] of entries) {
    const bytes = texts.get(relOf(entry)).toString("utf8");
    const needle = entry.via ?? mod.split("/").pop();
    assert.ok(
      bytes.includes(needle),
      `${mod}: owner ${entry.owner}.test.mjs must reference "${needle}" — the via name is the package-level lockstep the suite actually carries`,
    );
    assert.ok(
      typeof entry.note === "string" && entry.note.length >= 12,
      `${mod}: the note must say how the module is exercised — the census is the per-module why behind the coverage estimate`,
    );
    assert.ok(["direct", "indirect"].includes(entry.mode), `${mod}: unknown mode "${entry.mode}"`);
  }
});

test("#590 the tmpdir-copy→origin mapping is pinned: v8tolcov attributes deleted herdrbroker/herdrladder-mod copies to their herdr/src originals and merges duplicate copies by union of executed lines", () => {
  const inspect = join(ROOT, "herdr", "src", "herdr-broker/herdr-broker-inspect.mjs");
  const ladder = join(ROOT, "herdr", "src", "herdr/herdr-ladder.mjs");
  for (const f of [inspect, ladder]) {
    assert.ok(existsSync(f), `${f} must exist — renaming it detaches the tmpdir-copy mapping and this pin fails loudly instead of the module silently returning to unmeasured`);
  }
  const offsetAfterLine = (file, lineNo) => {
    const lines = readFileSync(file, "utf8").split("\n");
    let off = 0;
    for (let i = 0; i < lineNo; i++) off += lines[i].length + 1;
    return off;
  };
  const fn = (url, ranges) => ({ url, functions: [{ functionName: "", ranges, isBlockCoverage: true }] });
  const v8dir = mkdtempSync(join(tmpdir(), "v8copypin-"));
  const outdir = mkdtempSync(join(tmpdir(), "v8copypin-out-"));
  try {
    const stillHere = join(v8dir, "renamed-copy.mjs");
    writeFileSync(stillHere, readFileSync(inspect));
    const inspectText = readFileSync(inspect, "utf8");
    const capture = {
      result: [
        fn("file:///tmp/herdrbroker-pinfix-aaa/herdr-broker-inspect.mjs", [{ startOffset: 0, endOffset: offsetAfterLine(inspect, 10), count: 1 }]),
        fn("file:///tmp/herdrbroker-pinfix-bbb/herdr-broker-inspect.mjs", [{ startOffset: offsetAfterLine(inspect, 20), endOffset: inspectText.length, count: 1 }]),
        fn(`file://${stillHere}`, [{ startOffset: offsetAfterLine(inspect, 10), endOffset: offsetAfterLine(inspect, 20), count: 1 }]),
        fn("file:///tmp/herdrladder-mod-pinfix-ccc/herdr-ladder.mjs", [{ startOffset: 0, endOffset: readFileSync(ladder, "utf8").length, count: 1 }]),
        fn("file:///tmp/herdrbroker-pinfix-ddd/herdr-broker-renamed-away.mjs", [{ startOffset: 0, endOffset: 50, count: 1 }]),
      ],
    };
    writeFileSync(join(v8dir, "v8-capture.json"), JSON.stringify(capture));
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8dir, "--out", outdir], { encoding: "utf8" });
    assert.equal(r.status, 0, `v8tolcov failed: ${r.stderr}`);
    const summary = readFileSync(join(outdir, "js-summary.txt"), "utf8");
    const inspectRows = summary.split("\n").filter((l) => l.includes("herdr-broker-inspect"));
    assert.equal(inspectRows.length, 1, `exactly one merged row for the origin, not one per copy (got ${inspectRows.length}: ${JSON.stringify(inspectRows)})`);
    const contentLines = inspectText.replace(/\n$/, "").split("\n").length;
    assert.match(
      inspectRows[0],
      new RegExp(`^herdr/src/herdr-broker/herdr-broker-inspect\\.mj\\s+${contentLines}/${contentLines}\\s`),
      `the merged row is the union of the three copies' executed lines (lines 1-10 from the deleted aaa copy, 11-19 from the hash-attributed still-existing copy, 20-${contentLines} from the deleted bbb copy) — no single copy covers it all`,
    );
    const ladderRows = summary.split("\n").filter((l) => l.includes("herdr-ladder"));
    assert.equal(ladderRows.length, 1, `the deleted herdrladder-mod copy attributes to its original (got ${ladderRows.length} rows)`);
    assert.match(ladderRows[0], /^herdr\/src\/herdr\/herdr-ladder\.mjs\s+(\d+)\/\1\s/, `the ladder row is fully covered and keyed at the original (got: ${ladderRows[0]})`);
    assert.ok(!summary.includes("tmp/herdr"), "no tmp/herdr* rows may appear — the copies are attributed, not reported as separate files");
    assert.ok(!summary.includes("renamed-away"), "a copy whose basename matches no tracked original is dropped, never guessed onto some file");
    assert.match(summary, /unattributed scripts dropped: 1/, "exactly the basename-miss copy is dropped");
  } finally {
    rmSync(v8dir, { recursive: true, force: true });
    rmSync(outdir, { recursive: true, force: true });
  }
});

const COCKPIT_SEAM_TESTS = [
  "vito/front-end/test/api-client-seam.test.ts",
  "vito/front-end/test/domain-build.test.ts",
  "vito/front-end/test/pi-model-pill.test.tsx",
  "vito/front-end/test/proxy.test.ts",
  "vito/front-end/test/run-live.test.tsx",
  "vito/front-end/test/stub.test.ts",
  "vito/front-end/test/task-facts.test.tsx",
  "vito/front-end/test/vendor-integrity.test.ts",
];

test("#591 the cockpit's seam tests are a census group — the file set is exact, none of it is gone, none of it skips itself silent", () => {
  const tracked = repoFiles(["vito/front-end/test/*.test.ts", "vito/front-end/test/*.test.tsx"], ROOT);
  assert.deepEqual(
    tracked,
    [...COCKPIT_SEAM_TESTS].sort(),
    "vito/front-end/test is the cockpit's only owned coverage — it is excluded from the JS_MAP by design (the vendored src tests never run here) and no coverage provider measures it, so this census is the floor: a new seam test joins the list in the same change, and a removed one shrinks it deliberately",
  );
  for (const file of COCKPIT_SEAM_TESTS) {
    assert.ok(existsSync(resolve(ROOT, file)), `${file} is gone — restore it or shrink the census in the same change; the seam tests' disappearance must be a red run`);
    const text = readFileSync(resolve(ROOT, file), "utf8");
    assert.doesNotMatch(
      text,
      /\b(xit|xdescribe)\b|\b(describe|it|test)\.(skip|todo)\b/,
      `${file} carries a skip marker — a skipped seam test is a disappearance in place: the vitest run stays green while the coverage is gone`,
    );
  }
});
