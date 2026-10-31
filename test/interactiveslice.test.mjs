// Seam: the installer's interactive-scaffold phase (slice ② of the installer
// split, #128 — follows the shape slice ① proved in bin/lib/afkslice.sh).
// The scaffold is pure generation: everything from the loose-extensions copy
// through the tui.mts render moves from bin/init-repo.sh into
// bin/lib/interactiveslice.sh (installer-private: never shipped, never in the
// manifest), behind ONE entry function:
//
//   phase_interactive_scaffold
//
// Explicit args in: none — the phase's inputs are the host config globals
// (pk_parse style, documented in the module header) and the shared
// models.json the caller already generated. Artifacts written:
// .sandcastle/.pi/extensions/* (loose files), .sandcastle/.pi/agent/* (pi
// context), .sandcastle/advisor.json (gated copy), .sandcastle/Dockerfile
// (template render), .sandcastle/herdr-{working,broker,ladder}.mjs,
// .sandcastle/tui.mts. No verdict buckets — the phase communicates via
// artifacts and die() (documented in the header). Dies on refusal (host
// die()). Out of bounds (stay installer-side): the interactive
// .dockerignore hygiene + SETUP doc, the launcher render, the shipped-files
// manifest, the secret-literal gate call site, the build+smoke battery, the
// done banner.
//
// Offline proof: no docker, no stock init — fixture-driven byte/value asserts
// against a fake HOME. The Dockerfile render is already a render_template
// consumer (its bytes are pinned by test/templategolden.test.mjs + the live
// run); here the phase's DECISIONS are pinned: what gets copied, gated,
// rendered with which values.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "interactiveslice.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

// Provisioning-time values, frozen to match the other slice fixtures.
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture";
const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

// A fixture repo + fake HOME: the phase reads the host pi config from
// $HOME/.pi/agent (extensions, context files, advisor.json).
function fixtureRepo({ advisor = "clean", loose = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "intslice-"));
  const home = join(dir, "home");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "extensions", "loose-one", "ext.ts"), "// loose extension\n");
  writeFileSync(join(home, ".pi", "agent", "APPEND_SYSTEM.md"), "system suffix\n");
  writeFileSync(join(home, ".pi", "agent", "AGENTS.md"), "# agent instructions\n");
  if (advisor === "clean") {
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ models: [{ id: "glm-5.3-flash" }] }, null, 2) + "\n");
  } else {
    // A literal-key shape the word-bounded matcher catches (sk- + 8+ alnum).
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ apiKey: "sk-0123456789abcdef" }, null, 2) + "\n");
  }
  if (!loose) rmSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true, force: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  for (const name of ["docker", "gh"]) writeFileSync(join(dir, "stub", name), "#!/bin/sh\nexit 1\n");
  // ADR-0010: the phase pins the pi CLI version via `pi --version` — stub it
  // so the rendered Dockerfile is host-independent (deterministic fixture).
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "docker"), 0o755);
  chmodSync(join(dir, "stub", "gh"), 0o755);
  chmodSync(join(dir, "stub", "pi"), 0o755);
  return { dir, home };
}

const FORK_SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");

// A minimal installer-checkout skeleton: the real bin/lib/tpl plus a fork
// source, so a test can kill exactly ONE provisioning input (a template, the
// fork) without the earlier phases dying first.
function fixtureInstallerSkeleton({ dropTpl } = {}) {
  const sdir = mkdtempSync(join(tmpdir(), "intslice-inst-"));
  const bin = join(sdir, "bin");
  mkdirSync(join(bin, "lib"), { recursive: true });
  cpSync(join(TPL_DIR), join(bin, "lib", "tpl"), { recursive: true });
  if (dropTpl) rmSync(join(bin, "lib", "tpl", dropTpl));
  mkdirSync(join(sdir, ".sandcastle", ".pi", "extensions"), { recursive: true });
  cpSync(FORK_SRC, join(sdir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"));
  return sdir;
}

function runPhase(repo, home) {
  const buckets = join(repo, "buckets.txt");
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'WARNINGS=""',
    'warn() { WARNINGS="$WARNINGS|$*"; }',
    // Host helpers the phase consumes (installer-defined; the gate's call
    // site stays installer-side, but the per-file matchers are the real
    // secretgate.sh ones — offline, pure bash).
    'mkdir -p .sandcastle',
    // The config globals (pk_parse style), exactly as the installer sets them.
    `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
    `HOME=${JSON.stringify(home)}`,
    `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
    `THINKING=${JSON.stringify(THINKING)}`,
    `IMAGE=${JSON.stringify(IMAGE)}`,
    `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
    'NPM_EXTENSIONS=("pi-advisor-flow")',
    'LOOSE_EXTENSIONS=("loose-one")',
    'PI_CONFIG_FILES=("APPEND_SYSTEM.md" "AGENTS.md")',
    `source ${JSON.stringify(MODULE)}`,
    'phase_interactive_scaffold',
    '{ printf "warnings=%s\\n" "$WARNINGS"; } > ' + JSON.stringify(buckets),
  ].join("\n");
  return { r: spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${join(repo, "stub")}:${process.env.PATH}` } }), buckets };
}

const readBucket = (txt, key) => {
  const line = txt.split("\n").find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
};

test("#128: tui.mts renders with the derived model/thinking/image and the no-inheritance guards", () => {
  const { dir, home } = fixtureRepo();
  try {
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const tui = readFileSync(join(dir, ".sandcastle", "tui.mts"), "utf8");
    assert.ok(tui.includes(`const MODEL_REF = "${MODEL_REF}";`) && tui.includes(`const THINKING = "${THINKING}";`), "tui.mts must bake the qualified model ref + thinking");
    assert.ok(tui.includes(`imageName: "${IMAGE}"`), "tui.mts must bake the interactive image name");
    for (const k of [...KEYS.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]) {
      assert.ok(tui.includes(`delete process.env.${k}`), `tui.mts must carry the ${k} no-inheritance guard (#91; TAILSCALE_AUTHKEY since #219)`);
    }
    // The herdr payload trio ships next to it (placeholder-free tpls — the
    // render is a plain copy, so bytes == tpl).
    for (const name of ["herdr-working.mjs", "herdr-broker.mjs", "herdr-ladder.mjs"]) {
      const out = readFileSync(join(dir, ".sandcastle", name));
      assert.ok(out.equals(readFileSync(join(TPL_DIR, name.replace(".mjs", "") + ".mjs.tpl"))), `${name} must be the byte-exact template copy`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: Dockerfile renders with the npm list and NO baked advisor block (ADR-0007)", () => {
  const { dir, home } = fixtureRepo();
  try {
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const df = readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8");
    assert.ok(df.includes('"pi-advisor-flow"'), "the Dockerfile must bake the npm extension list");
    // ADR-0007: the config is mounted at container start — a clean
    // advisor.json is STAGED for the mount, never COPYed into the image.
    assert.ok(!/^COPY[^\n]*advisor\.json/m.test(df), "no advisor COPY block may remain (config is mounted, not baked)");
    assert.ok(!/^COPY[^\n]*models\.json/m.test(df), "no models.json COPY block may remain (config is mounted, not baked)");
    assert.ok(df.includes("COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh"), "the entrypoint wrapper must be baked");
    const adv = readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8");
    assert.ok(adv.includes("glm-5.3-flash"), "the host advisor.json must be staged at .sandcastle/ for the mount");
    assert.ok(existsSync(join(dir, ".sandcastle", "entrypoint.sh")), "the phase must render .sandcastle/entrypoint.sh (a build hash input)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: extensions and pi context copy from the host config; absent items warn-skip", () => {
  const { dir, home } = fixtureRepo();
  try {
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "extensions", "loose-one", "ext.ts")), "the loose extension must be copied into .sandcastle/.pi/extensions/");
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "agent", "APPEND_SYSTEM.md")), "APPEND_SYSTEM.md must be copied into .sandcastle/.pi/agent/");
    assert.ok(existsSync(join(dir, ".sandcastle", ".pi", "agent", "AGENTS.md")), "AGENTS.md must be copied into .sandcastle/.pi/agent/");
    // A missing item must not kill the run (warn-skip semantics preserved).
    rmSync(join(home, ".pi", "agent", "AGENTS.md"));
    rmSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true, force: true });
    const { r: r2, buckets: b2 } = runPhase(dir, home);
    assert.equal(r2.status, 0, `absent items must warn-skip, not die: ${r2.stderr}`);
    const warns = readBucket(readFileSync(b2, "utf8"), "warnings");
    assert.match(warns, /AGENTS\.md/, "the missing context file must be warned about");
    assert.match(warns, /loose-one/, "the missing extension must be warned about");
    void buckets;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: the advisor gate refuses a literal-key advisor.json — NOT baked, run survives", () => {
  const { dir, home } = fixtureRepo({ advisor: "dirty" });
  try {
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, "a refused advisor.json must not kill the provisioning run");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.json")), "the dirty advisor.json must NOT be baked");
    const df = readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8");
    assert.ok(!df.includes("advisor.json /home/agent"), "the advisor COPY block must be absent");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /advisor\.json/, "the refusal must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#128: a broken template render dies (fail-closed refusal)", () => {
  const { dir, home } = fixtureRepo();
  // A full installer skeleton minus ONE template: the fork provisioning (the
  // earlier #184 step) must succeed so the die genuinely comes from the
  // render, not from a missing fork source.
  const sdir = fixtureInstallerSkeleton({ dropTpl: "herdr-broker.mjs.tpl" });
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(dir)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `SCRIPT_DIR=${JSON.stringify(join(sdir, "bin"))}`,
      `HOME=${JSON.stringify(home)}`,
      `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
      `THINKING=${JSON.stringify(THINKING)}`,
      `IMAGE=${JSON.stringify(IMAGE)}`,
      `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
      'NPM_EXTENSIONS=()',
      'LOOSE_EXTENSIONS=()',
      'PI_CONFIG_FILES=()',
      `source ${JSON.stringify(MODULE)}`,
      'phase_interactive_scaffold',
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.notEqual(r.status, 0, "a missing template must die, not render garbage");
    assert.match(r.stderr, /ERROR: /, "the refusal must carry the host die() banner");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(sdir, { recursive: true, force: true });
  }
});

test("loose extensions are copied by value: host symlinks never become dangling image links", () => {
  // Live regression (2026-10-20): ~/.pi/agent/extensions/subagent is a symlink
  // into the Homebrew pi package, so `cp -R` reproduced an ABSOLUTE link at
  // .sandcastle/.pi/extensions/subagent/{agents,index}.ts — a path that exists
  // on the host and nowhere in the image. The extension then loads as a missing
  // file inside the sandbox, with no error at build time.
  const slice = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslice.sh"), "utf8");
  assert.match(slice, /cp -RL "\$src" "\$EXT_DIR\/\$item"/, "the copy must dereference symlinks");
  assert.ok(!/cp -R "\$src"/.test(slice), "a bare cp -R would preserve host links");
  assert.match(slice, /find "\$EXT_DIR" -type l/, "and the phase refuses any link that survived");
});

test("#184: a fresh repo gets the broker fork provisioned from the installer checkout", () => {
  const { dir, home } = fixtureRepo();
  try {
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    assert.ok(existsSync(staged), "the fork must exist in .sandcastle/.pi/extensions/ after a fresh provision");
    assert.ok(readFileSync(staged).equals(readFileSync(FORK_SRC)), "the staged fork must be the byte-exact installer copy");
    assert.match(readFileSync(staged, "utf8"), /REPO-OWNED FORK/, "and it is the fork (review-gate header), not stock");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#184: an existing fork is never clobbered — a drift from the installer copy warns", () => {
  const { dir, home } = fixtureRepo();
  try {
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(staged, readFileSync(FORK_SRC, "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing fork: ${r.stderr}`);
    assert.ok(readFileSync(staged, "utf8").endsWith("// deliberate local edit\n"), "repo-owned: the local edit must survive the re-run");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /differs from the installer/, "the drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#184: a stock herdr copy staged into the repo is still refused (silent-clobber tripwire kept)", () => {
  const { dir, home } = fixtureRepo();
  try {
    const staged = join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(staged, "// installed by herdr\n// managed by herdr\n// HERDR_INTEGRATION_ID=pi\nexport default function (pi) {}\n");
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 9, "the stock copy must die with the host die() (exit 9)");
    assert.match(r.stderr, /not the repo's fork/, "the refusal must name the clobber");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#184: an installer checkout without the fork dies with the remedy — never provisions fork-less", () => {
  const { dir, home } = fixtureRepo();
  // The skeleton has every template but NO fork source: the die must come
  // from the provisioning step, before any render.
  const sdir = fixtureInstallerSkeleton();
  rmSync(join(sdir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"));
  try {
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(dir)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { :; }',
      'warn() { :; }',
      `SCRIPT_DIR=${JSON.stringify(join(sdir, "bin"))}`,
      `HOME=${JSON.stringify(home)}`,
      `MODEL_REF=${JSON.stringify(MODEL_REF)}`,
      `THINKING=${JSON.stringify(THINKING)}`,
      `IMAGE=${JSON.stringify(IMAGE)}`,
      `PK_REQUIRED_LIST=${JSON.stringify(KEYS)}`,
      'NPM_EXTENSIONS=()',
      'LOOSE_EXTENSIONS=()',
      'PI_CONFIG_FILES=()',
      `source ${JSON.stringify(MODULE)}`,
      'phase_interactive_scaffold',
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    assert.equal(r.status, 9, "a fork-less installer checkout must die with the host die() (exit 9)");
    assert.match(r.stderr, /no fork to provision/, "the refusal must name the missing source + remedy");
    assert.ok(!existsSync(join(dir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts")), "no fork must appear in the repo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(sdir, { recursive: true, force: true });
  }
});
