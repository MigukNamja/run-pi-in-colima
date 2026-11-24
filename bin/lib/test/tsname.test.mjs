
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseFlagSets } from "../../../harness/lib/doctrace.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TSNAME = resolve(ROOT, "bin", "lib", "tsname.sh");
const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");
const TUI = resolve(ROOT, "bin", "tui.sh");
const AFK = resolve(ROOT, "bin", "afk.sh");
const TUI_TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "tui.sh.tpl");
const AFK_TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "afk.sh.tpl");
const TUI_MTS_TPL = resolve(ROOT, "tui-run", "src", "tui-setup.mts.tpl");
const TUI_MTS = resolve(ROOT, ".sandcastle", "tui-setup.mts");
const EPI_TPL = resolve(ROOT, "bin", "lib", "slice", "tpl", "entrypoint.sh.tpl");
const EPI = resolve(ROOT, ".sandcastle", "entrypoint.sh");

const MATRIX = [
  ["work", "work"],
  ["WORK", "work"],
  ["Orch", "orch"],
  ["orchestrator", "orch"],
  ["a b c", "a-b"],
  ["foo_bar", "foo"],
  ["a  b", "a-b"],
  ["a_b_c d", "a-b"],
  ["café", "caf"],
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

const stubEnv = () => {
  const dir = mkdtempSync(join(tmpdir(), "tsname-stub-"));
  writeFileSync(join(dir, "docker"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "docker"), 0o755);
  chmodSync(join(dir, "gh"), 0o755);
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
    assert.equal(r.status, 0, `input ${JSON.stringify(input)}: floor must not fail`);
    assert.equal(r.stdout.replace(/\n+$/, ""), expected, `input ${JSON.stringify(input)} — the trailing newline is sed-implementation-dependent (BSD sed keeps the printf's missing newline off; GNU adds one) and the command-substitution caller strips it anyway`);
  }
});

test("differential: bash owner and sh floor agree on every matrix input", () => {
  const fnFile = join(mkdtempSync(join(tmpdir(), "tsname-floor-")), "fn.sh");
  writeFileSync(fnFile, extractFloor());
  for (const [input] of MATRIX) {
    const bashOut = bashSanitize(input).stdout.split("\n").slice(1).join("\n");
    const floorOut = floorSanitize(fnFile, input).stdout.replace(/\n$/, "");
    assert.equal(bashOut, floorOut, `input ${JSON.stringify(input)}`);
  }
});

test("idempotency: sanitize(sanitize(x)) == sanitize(x) — the launcher echo and the mint agree on re-entry", () => {
  const extras = ["work", "a-b", "x-y", "spac", "orch", "migu", "9-9", "ab-c", "pi-w"];
  for (const [input, expected] of MATRIX) {
    if (!expected) continue;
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
    assert.ok(!r.stderr.includes("docker daemon unreachable"), `args ${JSON.stringify(args)}: refused too late (docker checks ran)`);
  };
  refuse(["--name"], S.SENT_NAME_VALUE);
  refuse(["--name", "--attach"], S.SENT_NAME_VALUE);
  refuse(["--name", ""], "sanitizes to an empty tailnet label");
  refuse(["--name", "!!!"], "sanitizes to an empty tailnet label");
  refuse(["--name", "日本語"], "sanitizes to an empty tailnet label");
  refuse(["--name", "work", "--attach"], "--name cannot combine with --attach");
  refuse(["--attach", "--name", "work"], "--name cannot combine with --attach");
  refuse(["--name", "--"], S.SENT_NAME_VALUE);
  refuse(["--name="], "sanitizes to an empty tailnet label");
});

test("bin/tui.sh --name: repeated --name is last-wins (parsed, never folded into the prompt)", () => {
  const { env } = stubEnv();
  const r = spawnSync(TUI, ["--name", "work", "--name", "ORCH"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.ok(r.stdout.includes("==> Tailnet name label: orch (node joins as pi-tui-orch-<container id>)"), "the LAST --name must win and be echoed in sanitized form\nstdout: " + r.stdout);
  assert.ok(!r.stdout.includes("work (node joins"), "the superseded first label echoed");
});

test("bin/tui.sh --name: acceptance path sanitizes, echoes the label, exports, and never leaks the flag", () => {
  const S = readSentences([]);
  const DOCKER_DAEMON_REFUSAL = "docker daemon unreachable — is colima running? (colima start)";
  const { env } = stubEnv();
  const accept = (args, label) => {
    const r = spawnSync(TUI, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: stub docker must end the run`);
    assert.ok(
      r.stdout.includes(`==> Tailnet name label: ${label} (node joins as pi-tui-${label}-<container id>)`),
      `args ${JSON.stringify(args)}: label echo missing/wrong\nstdout: ${r.stdout}`,
    );
    assert.ok(r.stderr.includes(DOCKER_DAEMON_REFUSAL), `args ${JSON.stringify(args)}: did not proceed to docker checks`);
    assert.ok(!r.stderr.includes("sanitizes to an empty"), `args ${JSON.stringify(args)}: refused a good label`);
  };
  accept(["--name", "work"], "work");
  accept(["--name", "ORCH"], "orch");
  accept(["--name", "orchestrator"], "orch");
  accept(["--name=orch"], "orch");
  accept(["--name", "a b c", "hello world"], "a-b");
  accept(["-c", "--name", "work"], "work");
});

test("bin/tui.sh: -- after the boundary is prompt text — --name there is never parsed", () => {
  const { env } = stubEnv();
  const r = spawnSync(TUI, ["--", "--name", "work"], { cwd: ROOT, encoding: "utf8", env });
  assert.equal(r.status, 1);
  assert.ok(!r.stdout.includes("Tailnet name label"), "the boundary was not honored — --name leaked into the parser");
});

test("bin/afk.sh --name: same contract, inert echo, stripped from main.mts argv", () => {
  const S = readSentences(["SENT_NAME_VALUE"]);
  const DOCKER_DAEMON_REFUSAL = "docker daemon unreachable — is colima running? (colima start)";
  const { env } = stubEnv();
  const refuse = (args, needle) => {
    const r = spawnSync(AFK, args, { cwd: ROOT, encoding: "utf8", env });
    assert.equal(r.status, 1, `args ${JSON.stringify(args)}: expected refusal`);
    assert.ok(r.stderr.includes(needle), `args ${JSON.stringify(args)}: stderr misses the refusal\nstderr: ${r.stderr}`);
    assert.ok(!r.stderr.includes(DOCKER_DAEMON_REFUSAL), `args ${JSON.stringify(args)}: refused too late (docker checks ran)`);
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
    assert.ok(r.stderr.includes(DOCKER_DAEMON_REFUSAL), `args ${JSON.stringify(args)}: did not proceed to docker checks`);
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
  assert.ok(readFileSync(TUI_MTS_TPL, "utf8").includes(runnerNeedle), "tui-setup.mts.tpl lost the TUI_NAME mirror");
  assert.ok(readFileSync(TUI_MTS, "utf8").includes(runnerNeedle), "live tui-setup.mts lost the TUI_NAME mirror");

  const lib = readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  for (const needle of ['export TUI_NAME="$TS_LABEL"', "--name=*)", "--name cannot combine with --attach", "inert: the AFK image ships no tailscale binaries"]) {
    assert.ok(lib.includes(needle), `launcherlib.sh lost the #242 plumbing: ${needle}`);
  }
  assert.ok(TUI_TPL && readFileSync(TUI_TPL, "utf8").includes('launcher_stage_name join'), "tui.sh.tpl lost the stage call");
  assert.ok(readFileSync(AFK_TPL, "utf8").includes('launcher_stage_name inert'), "afk.sh.tpl lost the stage call");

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
  assert.throws(
    () => parseFlagSets('while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --a) X=1 ;;\n'),
    /not terminated/,
  );
  const parsed = parseFlagSets(
    'while [[ $# -gt 0 ]]; do\ncase "$1" in\n  --rebuild) R=1 ;;\n  --name=*) N=1 ;;\n  --attach) A=1 ;;\n  *) Z=1 ;;\nesac; shift\ndone',
  );
  assert.deepEqual([...parsed.accepted].sort(), ["--attach", "--rebuild"]);
  const initFlags = parseFlagSets(readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8"));
  assert.ok(initFlags.accepted.has("--yes") && initFlags.accepted.has("--model"), "init-repo.sh flag grounding broke");
});
