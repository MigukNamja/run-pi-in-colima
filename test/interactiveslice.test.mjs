
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readAllFiles } from "./lib/readall.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "interactiveslice.sh"), ISL_LIB = resolve(ROOT, "bin", "lib", "interactiveslicelib");
const TPL_DIR = resolve(ROOT, "bin", "lib", "tpl");

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:fixture";
const KEYS = "GREENPT_API_KEY TENSORX_API_KEY";

function fixtureRepo({ advisor = "clean", loose = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "intslice-")), home = join(dir, "home");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "extensions", "loose-one", "ext.ts"), "// loose extension\n");
  writeFileSync(join(home, ".pi", "agent", "APPEND_SYSTEM.md"), "system suffix\n");
  writeFileSync(join(home, ".pi", "agent", "AGENTS.md"), "# agent instructions\n");
  if (advisor === "clean") {
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ models: [{ id: "glm-5.3-flash" }] }, null, 2) + "\n");
  } else if (advisor === "dirty") {
    writeFileSync(join(home, ".pi", "agent", "advisor.json"), JSON.stringify({ apiKey: "sk-0123456789abcdef" }, null, 2) + "\n");
  }
  if (!loose) rmSync(join(home, ".pi", "agent", "extensions", "loose-one"), { recursive: true, force: true });
  mkdirSync(join(dir, "stub"), { recursive: true });
  writeFileSync(join(dir, "stub", "docker"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "gh"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "stub", "pi"), "#!/bin/sh\necho 9.9.9\n");
  chmodSync(join(dir, "stub", "docker"), 0o755), chmodSync(join(dir, "stub", "gh"), 0o755), chmodSync(join(dir, "stub", "pi"), 0o755);
  return { dir, home };
}

const FORK_SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");
const HERDR_SRC_NAMES = [
  "herdr-working.mjs",
  "herdr-broker.mjs",
  "herdr-broker-auth.mjs",
  "herdr-broker-connection.mjs",
  "herdr-broker-context.mjs",
  "herdr-broker-inspect.mjs",
  "herdr-broker-listen.mjs",
  "herdr-broker-pause.mjs",
  "herdr-broker-report.mjs",
  "herdr-broker-request.mjs",
  "herdr-broker-resume.mjs",
  "herdr-broker-session-meta.mjs",
  "herdr-broker-upstream.mjs",
  "herdr-broker-watchdog.mjs",
  "herdr-broker-wire.mjs",
  "herdr-ladder-channel.mjs",
  "herdr-ladder-tier.mjs",
  "herdr-ladder-wire.mjs",
  "herdr-ladder.mjs",
];
const TUI_RUN_SRC = resolve(ROOT, "tui-run", "src");
const TUI_SIBLING_NAMES = ["tui-setup.mts", "tui-attachgate.mts", "tui-herdr.mts", "tui-tailscale.mts", "tui-launch.mts"];
const tuiSrcName = (name) => (existsSync(join(TUI_RUN_SRC, `${name}.tpl`)) ? `${name}.tpl` : name);

function fixtureInstallerSkeleton({ dropSrc, dropTui } = {}) {
  const sdir = mkdtempSync(join(tmpdir(), "intslice-inst-")), bin = join(sdir, "bin");
  mkdirSync(join(bin, "lib"), { recursive: true });
  cpSync(join(TPL_DIR), join(bin, "lib", "tpl"), { recursive: true });
  for (const name of HERDR_SRC_NAMES) cpSync(join(ROOT, "herdr", "src", name), join(sdir, "herdr", "src", name));
  if (dropSrc) rmSync(join(sdir, "herdr", "src", dropSrc));
  for (const name of ["tui.mts.tpl", ...TUI_SIBLING_NAMES]) cpSync(join(TUI_RUN_SRC, tuiSrcName(name)), join(sdir, "tui-run", "src", name));
  if (dropTui) rmSync(join(sdir, "tui-run", "src", dropTui));
  mkdirSync(join(sdir, ".sandcastle", ".pi", "extensions"), { recursive: true });
  cpSync(FORK_SRC, join(sdir, ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts"));
  return sdir;
}

function runPhase(repo, home) {
  const buckets = join(repo, "buckets.txt"), script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { :; }',
    'WARNINGS=""',
    'warn() { WARNINGS="$WARNINGS|$*"; }',
    'mkdir -p .sandcastle',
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
    const renderherdr = readFileSync(resolve(ISL_LIB, "renderherdr.sh"), "utf8"), renderdocker = readFileSync(resolve(ISL_LIB, "renderdocker.sh"), "utf8");
    const tuirender = readFileSync(resolve(ROOT, "bin", "lib", "tuirender.sh"), "utf8"), pipatchrender = readFileSync(resolve(ROOT, "bin", "lib", "pipatchrender.sh"), "utf8");
    assert.ok(tuirender.includes('render_template .sandcastle/tui.mts "$SCRIPT_DIR/../tui-run/src/tui.mts.tpl"'), "the interactive render must read the runner's folder source (ADR-0030) — tui-run/src/tui.mts.tpl is the tracked production source");
    assert.ok(renderherdr.includes("render_tui_entry"), "the herdr render module drives the render through bin/lib/tuirender.sh");
    assert.ok(!renderherdr.includes("lib/tpl/tui.mts.tpl"), "the stale template path bin/lib/tpl/tui.mts.tpl must be gone from the render step");
    assert.ok(pipatchrender.includes(".sandcastle/pipatch.mjs"), "pipatchrender.sh assembles .sandcastle/pipatch.mjs from the split sources");
    assert.ok(renderdocker.includes("render_pipatch_assembled"), "the dockerfile render module drives the payload assembly through bin/lib/pipatchrender.sh");
    assert.ok(!renderdocker.includes("tui-run/src/pipatch.mjs"), "the slice step must not render the tui-run/src/pipatch sources directly — the assembly lives in pipatchrender.sh (#665, the entry is pipatch-cli.mjs)");
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.equal(readFileSync(join(dir, ".sandcastle", "pipatch.mjs"), "utf8"), readFileSync(resolve(ROOT, ".sandcastle", "pipatch.mjs"), "utf8"), "the scaffold's pipatch payload is byte-identical to the tracked twin");
    const tui = readFileSync(join(dir, ".sandcastle", "tui.mts"), "utf8"), launch = readFileSync(join(dir, ".sandcastle", "tui-launch.mts"), "utf8");
    assert.ok(tui.includes(`const MODEL_REF = "${MODEL_REF}";`) && tui.includes(`const THINKING = "${THINKING}";`), "tui.mts must bake the qualified model ref + thinking");
    assert.ok(tui.includes(`imageName: "${IMAGE}"`) && launch.includes("imageName,") && !launch.includes(`imageName: "${IMAGE}"`), "tui.mts bakes the interactive image tag (bin/tui.sh parses it there, ADR-0001); tui-launch.mts consumes it and must never re-pin");
    for (const k of [...KEYS.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]) {
      assert.ok(tui.includes(`delete process.env.${k}`), `tui.mts must carry the ${k} no-inheritance guard (#91/#219; with #337 the forwards map supplies the container copy and the delete keeps the dist fallback from re-importing the ambient value)`);
    }
    assert.ok(launch.includes("env: { ...passthroughEnv, ...proxyPlan.forwarded },"), "the planEnv forwards map merges over the passthrough env (#337, #327)");
    const staged = readAllFiles(dir, HERDR_SRC_NAMES.map((n) => join(".sandcastle", n))), sources = readAllFiles(ROOT, HERDR_SRC_NAMES.map((n) => join("herdr", "src", n)));
    for (const name of HERDR_SRC_NAMES) {
      assert.ok(
        staged.get(join(".sandcastle", name)).equals(sources.get(join("herdr", "src", name))),
        `${name} must be the byte-exact copy of herdr/src/${name} (ADR-0029)`,
      );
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
    const df = readFileSync(join(dir, ".sandcastle", "Dockerfile"), "utf8"), adv = readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8");
    assert.ok(df.includes('"pi-advisor-flow"'), "the Dockerfile must bake the npm extension list");
    assert.ok(!/^COPY[^\n]*advisor\.json/m.test(df), "no advisor COPY block may remain (config is mounted, not baked)");
    assert.ok(!/^COPY[^\n]*models\.json/m.test(df), "no models.json COPY block may remain (config is mounted, not baked)");
    assert.ok(df.includes("COPY entrypoint.sh /usr/local/bin/sandcastle-entrypoint.sh"), "the entrypoint wrapper must be baked");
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
  const drops = [...HERDR_SRC_NAMES.map((name) => ({ dropSrc: name, what: `the herdr module ${name}` })), { dropTui: "tui.mts.tpl", what: "the runner folder source" }];
  const base = fixtureRepo(), baseSkeleton = fixtureInstallerSkeleton(), shquote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  let cases;
  try {
    cases = drops.map((drop) => {
      const tag = (drop.dropSrc ?? drop.dropTui).replace(/[^A-Za-z0-9]+/g, "-");
      const dir = join(tmpdir(), `intslice-die-${tag}`), sdir = join(tmpdir(), `intslice-die-inst-${tag}`);
      rmSync(dir, { recursive: true, force: true });
      rmSync(sdir, { recursive: true, force: true });
      cpSync(base.dir, dir, { recursive: true });
      cpSync(baseSkeleton, sdir, { recursive: true });
      if (drop.dropSrc) rmSync(join(sdir, "herdr", "src", drop.dropSrc));
      if (drop.dropTui) rmSync(join(sdir, "tui-run", "src", drop.dropTui));
      return { ...drop, tag, dir, sdir, home: join(dir, "home") };
    });
    const caseScript = (c) =>
      [
        "set -euo pipefail",
        `cd ${JSON.stringify(c.dir)}`,
        'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
        'info() { :; }',
        'warn() { :; }',
        `SCRIPT_DIR=${JSON.stringify(join(c.sdir, "bin"))}`,
        `HOME=${JSON.stringify(c.home)}`,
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
    const driver = [
      "set -u",
      "fail=0",
      ...cases.flatMap((c) => {
        const err = join(c.dir, "die.err");
        return [
          `if bash -c ${shquote(caseScript(c))} 2>${JSON.stringify(err)}; then`,
          `  printf 'CASE ${c.tag}: UNEXPECTED-SUCCESS\\n'`,
          "  fail=1",
          `elif grep -q 'ERROR: ' ${JSON.stringify(err)}; then`,
          `  printf 'CASE ${c.tag}: DIED-AS-REQUIRED\\n'`,
          "else",
          `  printf 'CASE ${c.tag}: BANNER-MISSING\\n'`,
          `  cat ${JSON.stringify(err)}`,
          "  fail=1",
          "fi",
        ];
      }),
      "exit $fail",
    ].join("\n");
    const r = spawnSync("bash", ["-c", driver], { encoding: "utf8" });
    for (const c of cases) {
      assert.match(r.stdout, new RegExp(`CASE ${c.tag}: DIED-AS-REQUIRED`), `a missing ${c.what} must die with the host die() banner, not render garbage`);
    }
    assert.equal(r.status, 0, `every broken-template case must die, not render garbage:\n${r.stdout}`);
  } finally {
    if (cases) {
      for (const c of cases) {
        rmSync(c.dir, { recursive: true, force: true });
        rmSync(c.sdir, { recursive: true, force: true });
      }
    }
    rmSync(base.dir, { recursive: true, force: true });
    rmSync(baseSkeleton, { recursive: true, force: true });
  }
});

test("loose extensions are copied by value: host symlinks never become dangling image links", () => {
  const slice = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslicelib", "stage.sh"), "utf8");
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

const PAIR_SRC = resolve(ROOT, ".sandcastle", ".pi", "extensions");
const stagedPairPath = (dir, rel) => join(dir, ".sandcastle", ".pi", "extensions", ...rel.split("/"));

test("#374: a fresh repo gets prompt-history.ts, ask-user-question.ts and subagent/ provisioned from the installer checkout", () => {
  const { dir, home } = fixtureRepo();
  try {
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const pairRel = (rel) => join(".sandcastle", ".pi", "extensions", ...rel.split("/"));
    const rels = ["prompt-history.ts", "ask-user-question.ts", "subagent/index.ts", "subagent/agents.ts"];
    const staged = readAllFiles(dir, rels.map(pairRel)), sources = readAllFiles(ROOT, rels.map(pairRel));
    for (const rel of rels) {
      assert.ok(existsSync(stagedPairPath(dir, rel)), `the repo-owned extension must exist after a fresh provision: ${rel}`);
      assert.ok(
        staged.get(pairRel(rel)).equals(sources.get(pairRel(rel))),
        `the staged ${rel} must be the byte-exact installer copy (the repo file is the ADR-0016-stripped source of truth)`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#556 a deliberate edit inside an existing ask-user-question.ts is never clobbered — the drift warns", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "ask-user-question.ts"), readFileSync(join(PAIR_SRC, "ask-user-question.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing file: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "ask-user-question.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run",
    );
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /ask-user-question\.ts differs from the installer's/, "the file drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: an existing prompt-history.ts is never clobbered — a drift from the installer copy warns", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "prompt-history.ts"), readFileSync(join(PAIR_SRC, "prompt-history.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing file: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "prompt-history.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run",
    );
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /prompt-history\.ts differs from the installer's/, "the file drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: a deliberate edit inside an existing subagent/ is never clobbered — the DIRECTORY drift warns (recursively compared)", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions", "subagent"), { recursive: true });
    writeFileSync(stagedPairPath(dir, "subagent/index.ts"), readFileSync(join(PAIR_SRC, "subagent", "index.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a directory drift: ${r.stderr}`);
    assert.ok(
      readFileSync(stagedPairPath(dir, "subagent/index.ts"), "utf8").endsWith("// deliberate local edit\n"),
      "repo-owned: the local edit must survive the re-run (a host mirror would have reverted it)",
    );
    const warns = readBucket(readFileSync(buckets, "utf8"), "warnings");
    assert.match(warns, /subagent differs from the installer's/, "the warn names the compared item, not just the directory");
    assert.match(warns, /index\.ts differ|Only in/, "the warn carries the recursive diff's evidence — a file-only cmp -s on the directory exits 2 on both identical and differing copies, so this shape pins diff -r");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#374: a byte-identical provisioned set re-runs clean — no false drift warning from the directory case", () => {
  const { dir, home } = fixtureRepo();
  try {
    const first = runPhase(dir, home);
    assert.equal(first.r.status, 0, `first provision must succeed: ${first.r.stderr}`);
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `second provision must succeed: ${r.stderr}`);
    const warns = readBucket(readFileSync(buckets, "utf8"), "warnings");
    assert.ok(!warns.includes("differs from the installer's"), `byte-identical copies must not warn — cmp -s on identical FILES exits 0, but on DIRECTORIES it exits 2, so the directory case demands diff -rq; warnings were: ${warns}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 a symlink that survives into the staged extensions tree dies with the loose-extensions refusal", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    symlinkSync("./nowhere-at-all", join(dir, ".sandcastle", ".pi", "extensions", "stray-link"));
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 9, "the tripwire must die with the host die() (exit 9)");
    assert.match(r.stderr, /loose extensions contain symlink/, "the refusal names the surviving link");
    assert.match(r.stderr, /stray-link/, "and carries the find(1) evidence");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 a stale staged advisor.json is removed when the host copy is gone", () => {
  const { dir, home } = fixtureRepo({ advisor: "absent" });
  try {
    const staged = join(dir, ".sandcastle", "advisor.json");
    writeFileSync(staged, "{\"stale\": true}\n");
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive an absent host advisor.json: ${r.stderr}`);
    assert.ok(!existsSync(staged), "the stale staged copy must be removed — it can no longer be refreshed from the host");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 skill-tool shim drift from the installer copy warns — a deliberate edit stays", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".pi", "extensions"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), readFileSync(join(PAIR_SRC, "skill-tool.ts"), "utf8") + "\n// deliberate local edit\n");
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, `the run must survive a differing shim: ${r.stderr}`);
    assert.ok(readFileSync(join(dir, ".sandcastle", ".pi", "extensions", "skill-tool.ts"), "utf8").endsWith("// deliberate local edit\n"), "repo-owned: the local edit must survive the re-run");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /skill-tool\.ts differs from the installer's/, "the drift must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#528 a git-tracked staged render is untracked on the next provision, and legacy runtime-gh artifacts are cleaned", () => {
  const { dir, home } = fixtureRepo();
  try {
    mkdirSync(join(dir, ".sandcastle", ".cache", "gh"), { recursive: true });
    writeFileSync(join(dir, ".sandcastle", "install-gh-cli.sh"), "#!/bin/sh\n");
    writeFileSync(join(dir, ".sandcastle", ".gitignore"), ".cache/\n");
    const first = runPhase(dir, home);
    assert.equal(first.r.status, 0, `first provision must succeed: ${first.r.stderr}`);
    assert.ok(!existsSync(join(dir, ".sandcastle", "install-gh-cli.sh")), "the legacy installer script is removed");
    assert.ok(!existsSync(join(dir, ".sandcastle", ".cache", "gh")), "the legacy gh cache is removed");
    assert.ok(!readFileSync(join(dir, ".sandcastle", ".gitignore"), "utf8").includes(".cache/"), "the stale .cache/ entry is stripped from .gitignore");
    const git = (args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(git(["init", "-q"]).status, 0);
    assert.equal(git(["add", ".sandcastle/advisor.json"]).status, 0);
    assert.equal(git(["add", "-f", ".sandcastle/Dockerfile"]).status, 0, "the render is force-added — the untrack arm migrates a previously-tracked Dockerfile to gitignored state");
    rmSync(join(dir, "stub", "git"), { force: true });
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `re-provision must succeed with real git on PATH:\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    const tracked = git(["ls-files", "--", ".sandcastle/advisor.json", ".sandcastle/Dockerfile"]).stdout.trim();
    assert.equal(tracked, "", "both staged renders must be untracked (rm --cached) — the repo never bakes host config or rendered images");
    assert.ok(existsSync(join(dir, ".sandcastle", "advisor.json")) && existsSync(join(dir, ".sandcastle", "Dockerfile")), "untracking keeps the files on disk");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#595: a clean advisor pick promotes to the host config at staging time and is consumed", () => {
  const { dir, home } = fixtureRepo();
  try {
    const pickBody = `${JSON.stringify({ advisor: "greenpt/kimi-k3", advisorEffort: "high" }, null, 2)}\n`;
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), pickBody);
    const { r } = runPhase(dir, home);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the pick must be consumed by the promotion");
    assert.equal(readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8"), pickBody, "the pick replaces the host config");
    assert.ok(readFileSync(join(dir, ".sandcastle", "advisor.json"), "utf8").includes("kimi-k3"), "the promoted config is what stages for the mount");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#595: a dirty advisor pick is refused — the host config is untouched and the pick is removed", () => {
  const { dir, home } = fixtureRepo();
  try {
    const homeBefore = readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8");
    writeFileSync(join(dir, ".sandcastle", "advisor.pick.json"), `${JSON.stringify({ apiKey: "sk-0123456789abcdef" }, null, 2)}\n`);
    const { r, buckets } = runPhase(dir, home);
    assert.equal(r.status, 0, "a refused pick must not kill the provisioning run");
    assert.ok(!existsSync(join(dir, ".sandcastle", "advisor.pick.json")), "the refused pick must be removed");
    assert.equal(readFileSync(join(home, ".pi", "agent", "advisor.json"), "utf8"), homeBefore, "the host config must be untouched by a refused pick");
    assert.match(readBucket(readFileSync(buckets, "utf8"), "warnings"), /advisor\.pick\.json/, "the refusal must be warned about");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#666 the entry sources the topic modules from its own dir; every interactiveslice-set function is defined exactly once across the set", () => {
  const entry = readFileSync(MODULE, "utf8");
  const files = ["interactiveslicelib/stage.sh", "interactiveslicelib/provision.sh", "interactiveslicelib/renderdocker.sh", "interactiveslicelib/renderherdr.sh"], defs = new Map();
  for (const f of files) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", f), "utf8");
    assert.equal([...entry.matchAll(new RegExp(`^source "\\$INTERACTIVESLICE_DIR/${f}" \\|\\| return 1$`, "gm"))].length, 1, `${f} sourced exactly once from its own dir`);
    for (const m of src.matchAll(/^(\w+)\(\) \{/gm)) defs.set(m[1], [...(defs.get(m[1]) ?? []), f]);
  }
  assert.deepEqual([...defs.entries()].filter(([, s]) => s.length > 1), [], "one definition site per function in the interactiveslice set");
  assert.match(entry, /^phase_interactive_scaffold\(\) \{/m, "the orchestrator stays in the entry with the ladder");
});
