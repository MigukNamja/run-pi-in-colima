import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MODULE, MODEL_REF, THINKING, IMAGE, KEYS, fixtureRepo, HERDR_SRC_NAMES, fixtureInstallerSkeleton } from "../../../../harness/lib/interactiveslicekit.mjs";
import { cpTree } from "../../../../harness/lib/cptree.mjs";

test("#128: a broken template render dies (fail-closed refusal)", () => {
  const base = fixtureRepo(), baseSkeleton = fixtureInstallerSkeleton(), shquote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  let cases;
  try {
    const drops = [...HERDR_SRC_NAMES.map((name) => ({ dropSrc: name, what: `the herdr module ${name}` })), { dropTui: "tui.mts.tpl", what: "the runner folder source" }];
    cases = drops.map((drop) => {
      const tag = (drop.dropSrc ?? drop.dropTui).replace(/[^A-Za-z0-9]+/g, "-");
      const dir = join(tmpdir(), `intslice-die-${tag}`), sdir = join(tmpdir(), `intslice-die-inst-${tag}`);
      rmSync(dir, { recursive: true, force: true });
      rmSync(sdir, { recursive: true, force: true });
      cpTree(base.dir, dir, { recursive: true });
      cpTree(baseSkeleton, sdir, { recursive: true });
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
  const slice = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "bin", "lib", "slice", "interactiveslicelib", "stage.sh"), "utf8");
  assert.match(slice, /cp -RL "\$src" "\$EXT_DIR\/\$item"/, "the copy must dereference symlinks");
  assert.ok(!/cp -R "\$src"/.test(slice), "a bare cp -R would preserve host links");
  assert.match(slice, /find "\$EXT_DIR" -type l/, "and the phase refuses any link that survived");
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
