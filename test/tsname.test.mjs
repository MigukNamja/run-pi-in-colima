// #242 — tailnet name label: the sanitizer contract, both implementations,
// and the launcher parse surface.
//
// Three layers carry one rule (lowercase; every run of characters outside
// [a-z0-9] becomes ONE hyphen; edge hyphens trimmed; first 4 characters
// kept; a trailing hyphen the cut leaves re-trimmed; empty ⇒ refuse):
//
//   1. bin/lib/tsname.sh — the bash owner, sourced by BOTH launchers;
//   2. the entrypoint's ts_name_label() — the POSIX-sh enforcement FLOOR,
//      baked into the image, covering a direct `npx tsx .sandcastle/tui.mts`
//      launch where no launcher ran;
//   3. the launcher parse (tui.sh/afk.sh) — UX: echo the sanitized label,
//      refuse only what cleaning cannot fix (#126 posture), before any
//      image work.
//
// This suite pins:
//   - the matrix through BOTH implementations (differential — the two must
//     never drift; the floor is re-extracted from the RENDERED entrypoint,
//     i.e. the bytes that actually ship);
//   - idempotency: sanitize(sanitize(x)) == sanitize(x) (the launcher echo
//     and the mint must agree even when a sanitized value re-enters);
//   - the launcher refusal/acceptance paths, offline and deterministic on
//     docker-equipped hosts too (a stub `docker` that fails `docker info`
//     sits AFTER the name block, so every case exits 1 with a known
//     sentence and never reaches a real build);
//   - the template/rendered byte presence of the three seams (tmuxwrap
//     pattern): runner mirror line, launcher export, entrypoint mint.
//
// Not covered here: live tailscale naming (needs a real join — user-side
// acceptance in #242) and the runner's argv fold (the launcher strips
// --name before the fold; the parse loop's `*` arm is untouched).

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFlagSets } from "./lib/doctrace.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const TSNAME = resolve(ROOT, "bin", "lib", "tsname.sh");
const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");
const TUI = resolve(ROOT, "bin", "tui.sh");
const AFK = resolve(ROOT, "bin", "afk.sh");
const TUI_TPL = resolve(ROOT, "bin", "lib", "tpl", "tui.sh.tpl");
const AFK_TPL = resolve(ROOT, "bin", "lib", "tpl", "afk.sh.tpl");
const TUI_MTS_TPL = resolve(ROOT, "bin", "lib", "tpl", "tui.mts.tpl");
const TUI_MTS = resolve(ROOT, ".sandcastle", "tui.mts");
const EPI_TPL = resolve(ROOT, "bin", "lib", "tpl", "entrypoint.sh.tpl");
const EPI = resolve(ROOT, ".sandcastle", "entrypoint.sh");

// [input, expected]. "" means: sanitizes to empty — the refuse case.
const MATRIX = [
  ["work", "work"],
  ["WORK", "work"],
  ["Orch", "orch"],
  ["orchestrator", "orch"], // decided cap: truncated to the first 4 characters
  ["a b c", "a-b"], // the #242 body's own example
  ["foo_bar", "foo"], // the cut eats the hyphen the map produced
  ["a  b", "a-b"], // repeated separators collapse
  ["a_b_c d", "a-b"],
  ["café", "caf"], // non-ASCII is a separator run under LC_ALL=C, not a refusal
  ["a.b", "a-b"],
  ["9-9-", "9-9"],
  ["ab-cd", "ab-c"],
  ["-a-", "a"],
  ["a--b", "a-b"],
  ["abcd", "abcd"],
  ["abcde", "abcd"],
  ["MiGuK", "migu"],
  ["pi-work lab", "pi-w"],
  ["  spaced  ", "spac"],
  ["a//b", "a-b"],
  ["x y z w v", "x-y"],
  ["ab_cd_ef_gh", "ab-c"],
  ["a-b_c d", "a-b"],
  ["!!!", ""],
  ["", ""],
  ["   ", ""],
  ["--", ""],
  ["###", ""],
  ["Ø", ""],
  ["日本語", ""],
];

const bashSanitize = (input) =>
  spawnSync("bash", ["-c", 'source "$1" && out="$(tsname_sanitize "$2")"; rc=$?; printf "%s\\n%s" "$rc" "$out"', "tsname", TSNAME, input], {
    cwd: ROOT,
    encoding: "utf8",
  });

// Extract ts_name_label from the rendered entrypoint — the floor that ships.
const extractFloor = () => {
  const text = readFileSync(EPI, "utf8");
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === "ts_name_label() {");
  assert.ok(start !== -1, "rendered entrypoint lost ts_name_label() — the #242 floor is gone");
  const end = lines.indexOf("}", start);
  assert.ok(end > start, "ts_name_label() block is malformed in the rendered entrypoint");
  return lines.slice(start, end + 1).join("\n") + "\n";
};

const floorSanitize = (fnFile, input) =>
  spawnSync("sh", ["-c", '. "$1" && ts_name_label "$2"', "floor", fnFile, input], {
    cwd: ROOT,
    encoding: "utf8",
  });

const readSentences = (names) => {
  const r = spawnSync(
    "bash",
    ["-c", 'source "$1"; shift; for n in "$@"; do printf "%s=%s\\n" "$n" "${!n}"; done', "s", SENTENCES, ...names],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `sentences.sh did not source: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split("\n")) {
    if (!line) continue;
    const i = line.indexOf("=");
    out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
};

// A `docker` stub that fails `docker info`: sits after the launcher's name
// block, so every launcher invocation below exits 1 with a KNOWN sentence —
// deterministically, even on a host with real docker (no build can start).
const stubEnv = () => {
  const dir = mkdtempSync(join(tmpdir(), "tsname-stub-"));
  writeFileSync(join(dir, "docker"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(dir, "docker"), 0o755);
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } };
};

test("tsname_sanitize (bash owner) matches the #242 matrix", () => {
  for (const [input, expected] of MATRIX) {
    const r = bashSanitize(input);
    assert.equal(r.stdout, `${expected ? 0 : 1}\n${expected}`, `input ${JSON.stringify(input)}`);
  }
});

test("ts_name_label (sh floor, extracted from the RENDERED entrypoint) matches the same matrix", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsname-floor-")), "fn.sh");
  writeFileSync(fnFile, extractFloor());
  for (const [input, expected] of MATRIX) {
    const r = floorSanitize(fnFile, input);
    // The floor never signals a status (the entrypoint treats empty as "mint
    // today's default name"); only the LABEL BYTES are the contract here.
    // Empty in -> zero bytes out (sed terminates lines it has, and has none
    // when nothing survives the cleaning).
    assert.equal(r.status, 0, `input ${JSON.stringify(input)}: floor must not fail`);
    assert.equal(r.stdout, expected ? `${expected}\n` : "", `input ${JSON.stringify(input)}`);
  }
});

test("differential: bash owner and sh floor agree on every matrix input", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsname-floor-")), "fn.sh");
  writeFileSync(fnFile, extractFloor());
  for (const [input] of MATRIX) {
    const bashOut = bashSanitize(input).stdout.split("\n").slice(1).join("\n");
    const floorOut = floorSanitize(fnFile, input).stdout.replace(/\n$/, ""); // sed terminates its last line
    assert.equal(bashOut, floorOut, `input ${JSON.stringify(input)}`);
  }
});

test("idempotency: sanitize(sanitize(x)) == sanitize(x) — the launcher echo and the mint agree on re-entry", () => {
  const extras = ["work", "a-b", "x-y", "spac", "orch", "migu", "9-9", "ab-c", "pi-w"];
  for (const [input, expected] of MATRIX) {
    if (!expected) continue; // the empty case refuses before it can re-enter
    const once = bashSanitize(input).stdout.split("\n")[1];
    const twice = bashSanitize(once).stdout.split("\n")[1];
    assert.equal(twice, once, `input ${JSON.stringify(input)}`);
  }
  for (const input of extras) {
    const once = bashSanitize(input).stdout.split("\n")[1];
    const twice = bashSanitize(once).stdout.split("\n")[1];
    assert.equal(twice, once, `input ${JSON.stringify(input)}`);
  }
});

test("bin/tui.sh --name: refusal paths fire BEFORE docker checks, with the shared sentences", () => {
  const S = readSentences(["SENT_NAME_VALUE", "SENT_NAME_EMPTY"]);
  const { env } = stubEnv();
  const refuse = (args, needle) => {
    const r = spawnSync(TUI, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: expected refusal, got status ${r.status}`);
    assert.ok(r.stderr.includes(needle), `args ${JSON.stringify(args)}: stderr misses the refusal\nstderr: ${r.stderr}`);
    assert.ok(!r.stderr.includes(S.SENT_DOCKER_DAEMON), `args ${JSON.stringify(args)}: refused too late (docker checks ran)`);
  };
  refuse(["--name"], S.SENT_NAME_VALUE); // no value at all
  refuse(["--name", "--attach"], S.SENT_NAME_VALUE); // a flag is not a value
  refuse(["--name", ""], "sanitizes to an empty tailnet label"); // explicit empty
  refuse(["--name", "!!!"], "sanitizes to an empty tailnet label"); // cleans to empty
  refuse(["--name", "日本語"], "sanitizes to an empty tailnet label");
  refuse(["--name", "work", "--attach"], "--name cannot combine with --attach"); // either order
  refuse(["--attach", "--name", "work"], "--name cannot combine with --attach");
  refuse(["--name", "--"], S.SENT_NAME_VALUE); // even the -- separator is not a value
  refuse(["--name="], "sanitizes to an empty tailnet label"); // the = form with nothing after =
});

test("bin/tui.sh --name: repeated --name is last-wins (parsed, never folded into the prompt)", () => {
  const { env } = stubEnv();
  const r = spawnSync(TUI, ["--name", "work", "--name", "ORCH"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1); // stub docker ends the run after the name block
  assert.ok(r.stdout.includes("==> Tailnet name label: orch (node joins as pi-tui-orch-<container id>)"), "the LAST --name must win and be echoed in sanitized form\nstdout: " + r.stdout);
  assert.ok(!r.stdout.includes("work (node joins"), "the superseded first label echoed");
});

test("bin/tui.sh --name: acceptance path sanitizes, echoes the label, exports, and never leaks the flag", () => {
  const S = readSentences(["SENT_DOCKER_DAEMON"]);
  const { env } = stubEnv();
  const accept = (args, label) => {
    const r = spawnSync(TUI, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: stub docker must end the run`);
    assert.ok(
      r.stdout.includes(`==> Tailnet name label: ${label} (node joins as pi-tui-${label}-<container id>)`),
      `args ${JSON.stringify(args)}: label echo missing/wrong\nstdout: ${r.stdout}`,
    );
    assert.ok(r.stderr.includes(S.SENT_DOCKER_DAEMON), `args ${JSON.stringify(args)}: did not proceed to docker checks`);
    assert.ok(!r.stderr.includes("sanitizes to an empty"), `args ${JSON.stringify(args)}: refused a good label`);
  };
  accept(["--name", "work"], "work");
  accept(["--name", "ORCH"], "orch");
  accept(["--name", "orchestrator"], "orch"); // truncated + echoed as what WILL be used
  accept(["--name=orch"], "orch"); // the = form
  accept(["--name", "a b c", "hello world"], "a-b"); // label + initial prompt coexist
  accept(["-c", "--name", "work"], "work"); // resume flags unaffected
});

test("bin/tui.sh: -- after the boundary is prompt text — --name there is never parsed", () => {
  const { env } = stubEnv();
  const r = spawnSync(TUI, ["--", "--name", "work"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.ok(!r.stdout.includes("Tailnet name label"), "the boundary was not honored — --name leaked into the parser");
});

test("bin/afk.sh --name: same contract, inert echo, stripped from main.mts argv", () => {
  const S = readSentences(["SENT_NAME_VALUE", "SENT_DOCKER_DAEMON"]);
  const { env } = stubEnv();
  const refuse = (args, needle) => {
    const r = spawnSync(AFK, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: expected refusal`);
    assert.ok(r.stderr.includes(needle), `args ${JSON.stringify(args)}: stderr misses the refusal\nstderr: ${r.stderr}`);
    assert.ok(!r.stderr.includes(S.SENT_DOCKER_DAEMON), `args ${JSON.stringify(args)}: refused too late (docker checks ran)`);
  };
  refuse(["--name"], S.SENT_NAME_VALUE);
  refuse(["--name", "!!!"], "sanitizes to an empty tailnet label");

  const accept = (args, label) => {
    const r = spawnSync(AFK, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: stub docker must end the run`);
    assert.ok(
      r.stdout.includes(`Tailnet name label: ${label} (inert: the AFK image ships no tailscale binaries)`),
      `args ${JSON.stringify(args)}: inert label echo missing\nstdout: ${r.stdout}`,
    );
    assert.ok(r.stderr.includes(S.SENT_DOCKER_DAEMON), `args ${JSON.stringify(args)}: did not proceed to docker checks`);
  };
  accept(["--name", "work"], "work");
  accept(["--name", "ORCH"], "orch");
  accept(["--name=work"], "work");

  const help = spawnSync(AFK, ["-h"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(help.status, 0);
  assert.ok(help.stdout.includes("--name"), "afk.sh usage does not document --name");
});

test("seam bytes: the three layers carry the #242 plumbing (templates AND rendered copies)", () => {
  const runnerNeedle = "if (process.env.TUI_NAME) passthroughEnv.TUI_NAME = process.env.TUI_NAME;";
  assert.ok(readFileSync(TUI_MTS_TPL, "utf8").includes(runnerNeedle), "tui.mts.tpl lost the TUI_NAME mirror");
  assert.ok(readFileSync(TUI_MTS, "utf8").includes(runnerNeedle), "live tui.mts lost the TUI_NAME mirror");

  for (const [name, path] of [["tui.sh.tpl", TUI_TPL], ["bin/tui.sh", TUI]]) {
    const t = readFileSync(path, "utf8");
    assert.ok(t.includes('export TUI_NAME="$TS_LABEL"'), `${name} lost the TUI_NAME export`);
    assert.ok(t.includes("--name=*)"), `${name} lost the = form`);
    assert.ok(t.includes("--name cannot combine with --attach"), `${name} lost the attach refusal`);
  }
  for (const [name, path] of [["afk.sh.tpl", AFK_TPL], ["bin/afk.sh", AFK]]) {
    const t = readFileSync(path, "utf8");
    assert.ok(t.includes('export TUI_NAME="$TS_LABEL"'), `${name} lost the TUI_NAME export`);
    assert.ok(t.includes("inert: the AFK image ships no tailscale binaries"), `${name} lost the inert note`);
  }

  const epiTpl = readFileSync(EPI_TPL, "utf8");
  const epi = readFileSync(EPI, "utf8");
  for (const [name, text] of [["entrypoint.sh.tpl", epiTpl], ["rendered entrypoint.sh", epi]]) {
    assert.ok(text.includes("ts_name_label() {"), `${name} lost the floor function`);
    assert.ok(text.includes('TS_LABEL="$(ts_name_label "${TUI_NAME:-}")"'), `${name} lost the label call`);
    assert.ok(text.includes('--hostname="$TS_HOSTNAME"'), `${name} lost the mint`);
    assert.ok(
      !text.includes('--hostname="pi-tui-$(hostname)"'),
      `${name} still carries the old inline hostname in the up call`,
    );
  }
});

test("parseFlagSets: the #242 flag grounding did not hollow the extractor out (negative tests)", () => {
  // An unterminated case block still throws — the end-anchor relaxation only
  // tolerates INDENTED esac, never a missing one.
  assert.throws(
    () => parseFlagSets('while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --a) X=1 ;;\n'),
    /not terminated/,
  );
  // Malformed arm tokens stay skipped (the *)-wildcard rule): --name=* is not
  // a bare flag arm; the bare --name arm is what grounds the flag.
  const parsed = parseFlagSets(
    'while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --rebuild) R=1 ;;\n  --name=*) N=1 ;;\n  --attach) A=1 ;;\n  *) Z=1 ;;\nesac; shift\ndone',
  );
  assert.deepEqual([...parsed.accepted].sort(), ["--attach", "--rebuild"]);
  // The installer's own column-0 shape still parses — the grounding never
  // depended on the launcher templates alone.
  const initFlags = parseFlagSets(readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8"));
  assert.ok(initFlags.accepted.has("--yes") && initFlags.accepted.has("--model"), "init-repo.sh flag grounding broke");
});
