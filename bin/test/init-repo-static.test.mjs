import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

test("#150: the pi-list probe uses mktemp — no /tmp/init-pi-list.$$ literal remains", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(
    !src.includes("/tmp/init-pi-list.$$"),
    "the probe must not redirect through the PID-guessable /tmp/init-pi-list.$$ (CWE-377, #150) — capture the path with mktemp instead",
  );
});

test("#150: the pi-list probe captures its output path via mktemp with the TMPDIR fallback", () => {
  const ibuild = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "image", "interactivebuild.sh"), "utf8");
  assert.ok(
    ibuild.includes('mktemp "${TMPDIR:-/tmp}/init-pi-list.XXXXXX"'),
    "the probe must capture its output path once via mktemp \"${TMPDIR:-/tmp}/init-pi-list.XXXXXX\" (#150) — the repo convention (clean.sh) and the || die guard",
  );
});

test("#150: no redirect into a PID-suffixed /tmp path exists anywhere in the installer", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const hits = [...src.matchAll(/>\s*\/tmp\/\S*\$\$/g)];
  assert.deepEqual(
    hits,
    [],
    `no >/tmp/….pid redirect may exist in bin/init-repo.sh (#150 guards the whole class) — found: ${hits.map((m) => m[0]).join(", ")}`,
  );
});

const PLAN = /^INITREPO_LADDER=\($\n([\s\S]*?)^\)$/m;

const planSteps = (src) => {
  const plan = src.match(PLAN);
  assert.ok(plan, "the entry must carry a named ordered phase plan — INITREPO_LADDER=( ... ) with one step per line");
  return plan[1].split("\n").filter((l) => l !== "");
};

const stepBody = (src, step) => {
  const body = src.match(new RegExp(`^${step}\\(\\) \\{\\n([\\s\\S]*?)^\\}$`, "m"));
  assert.ok(body, `${step} must be a named function so a step can be replaced or reordered without touching the ladder`);
  return body[1];
};

test("#2112: the phase plan is a named, ordered ladder of injectable steps", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const steps = planSteps(src);
  assert.ok(steps.length >= 10, `the plan must name every phase, found ${steps.length}`);
  for (const step of steps) {
    assert.match(step, /^[a-z][a-z0-9_]*$/, `each plan entry is a bare step name, found ${JSON.stringify(step)}`);
    assert.ok(src.includes(`\n${step}() {\n`), `${step} must be a function the entry defines`);
  }
  assert.equal(new Set(steps).size, steps.length, "a phase appears in the plan once");
});

test("#2112: the entry walks the plan step by step, and the plan's ends are the clean dispatch and the receipt", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const walker = src.match(/^initrepo_walk_ladder\(\) \{\n([\s\S]*?)^\}$/m);
  assert.ok(walker, "the entry must walk the plan through a named walker");
  assert.match(walker[1], /for [a-z_]+ in "\$@"; do/, "the walker takes its steps as arguments — that is the injection seam");
  assert.match(walker[1], /"\$[a-z_]+"/);
  assert.match(
    src,
    /^if \[\[ "\$\{BASH_SOURCE\[0\]\}" == "\$0" \]\]; then\ninitrepo_walk_ladder "\$\{INITREPO_LADDER\[@\]\}"\nfi$/m,
    "sourcing the entry must define the plan without running it, or a step can never be swapped",
  );

  const steps = planSteps(src);
  assert.match(stepBody(src, steps[0]), /\bphase_clean\b/, "the first step is the --clean dispatch, which exits before any provisioning");
  assert.match(stepBody(src, steps[steps.length - 1]), /^print_done_banner$/m,
    "the last step is the done-summary dispatch — the banner is the run's receipt");
  assert.match(stepBody(src, steps[1]), /^errtrap_phase "key gate/, "the key gate arms the errtrap phase name before any refusal can fire");
  assert.match(
    steps.map((step) => stepBody(src, step)).join("\n"),
    /\bgitleakspin_report_sync\b[\s\S]*\bphase_preflight\b/,
    "the preflight step must run the leak spin before the preflight phase, as today's ladder does",
  );
});

test("#2112: every initrepolib topic module is sourced exactly once, and the plan reaches its phase owners", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const steps = planSteps(src).map((step) => stepBody(src, step)).join("\n");
  const called = new Set(
    [...steps.matchAll(/\b(phase_[a-z_]+|print_done_banner)\b/g)].map((m) => m[1]),
  );
  const modules = readdirSync(resolve(ROOT, "bin", "lib", "initrepolib")).filter((f) => f.endsWith(".sh"));
  assert.ok(modules.length >= 5, `the initrepolib topic modules must still exist, found ${modules.length}`);

  let reached = 0;
  for (const file of modules) {
    const re = new RegExp(`^source "\\$SCRIPT_DIR/lib/initrepolib/${file}"$`, "gm");
    assert.equal(
      (src.match(re) ?? []).length,
      1,
      `bin/lib/initrepolib/${file} is an extracted topic module, so the entry must source it exactly once at line start — including a data-only module the plan reaches through a variable rather than a function call (#666 extraction)`,
    );
    const mod = readFileSync(resolve(ROOT, "bin", "lib", "initrepolib", file), "utf8");
    const defined = [...mod.matchAll(/^([a-z_][a-z0-9_]*)\(\) \{/gm)].map((m) => m[1]);
    if (defined.some((fn) => called.has(fn))) reached += 1;
  }
  assert.ok(reached >= 4, `the plan must reach at least four phase owners, reached ${reached}`);
  for (const fn of ["phase_preflight", "phase_repo_deps", "phase_context", "phase_models_file", "print_done_banner"]) {
    assert.ok(called.has(fn), `the plan must call ${fn} — a phase that stops being called is the gap this ticket closes`);
  }
});

test("#666: usage() reads the extracted header from the topic module, not the installer's own bytes", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^usage\(\) \{ cat "\$SCRIPT_DIR\/lib\/initrepolib\/usage\.txt"; \}$/m,
    "usage() must cat the extracted header (bin/lib/initrepolib/usage.txt), not awk the installer's own bytes");
});

test("#2226: the afk-init mktemp scratch is owned by an EXIT trap — every exit path removes it", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const mk = src.match(/^AFK_TMP="\$\(mktemp -d "\$\{TMPDIR:-\/tmp\}\/afk-init\.XXXXXX"\)"$/m);
  assert.ok(mk, "the scratch dir must come from mktemp under the TMPDIR fallback");
  const trapAt = src.search(/^trap 'rm -rf "\$AFK_TMP"' EXIT$/m);
  assert.ok(trapAt > -1, "bin/init-repo.sh must install trap 'rm -rf \"$AFK_TMP\"' EXIT right after the mktemp — a die between the mktemp and the slice's own cleanup would otherwise strand afk-init.* in whatever TMPDIR the caller supplied (#2226)");
  assert.ok(trapAt > mk.index, "the EXIT trap must be installed after the mktemp that creates the dir it removes");
});
