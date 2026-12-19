import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { FULL_SCRIPT, makeAfkrunlogSandbox, pairDecorated, runAfkrunlogScript, tagOf } from "../../../harness/lib/afkrunlogfixture.mjs";

test("#287 afk_run_logged: both tee chains drain into the log, and the select tail decorates live and drops the firehose", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const r = runAfkrunlogScript(dir, FULL_SCRIPT);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `stdout:\n${r.stdout}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.match(log, /^▶ AFK RUN — image sandcastle:fixture$/m, "the run header must be in the log");
    assert.match(log, /^  agent branch: .+ · raw run log: tail -F .+$/m, "the startup pair must reach the log through the stdout chain's decorator");
    assert.match(log, /^child-stdout-line$/m, "the stdout chain must drain into the log before return");
    assert.match(log, /^child-stderr-line$/m, "the stderr chain must drain into the log before return");
    assert.match(log, /^✓ ISSUE #9 : \[title unresolved\]$/m, "the select tail must decorate the per-run marker into the log live");
    assert.ok(!log.includes("firehose-one") && !log.includes("firehose-two"), "the select tail must drop the per-run firehose");
    assert.ok(!log.includes("[Agent] Started on branch"), "the select tail must not leak the raw pair");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afk_run_logged: the capture holds the raw child bytes, no tail outlives the return, and cleanup empties the work dir", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const r = runAfkrunlogScript(dir, FULL_SCRIPT);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const work = r.stdout.match(/^work=(.*)$/m)?.[1] ?? "";
    assert.ok(work.length > 0, "afk_run_logged must export the scratch work dir");
    const capBlob = r.stdout.match(/^capture-begin\n([\s\S]*)\ncapture-end$/m)?.[1] ?? "";
    assert.match(capBlob, /^child-stdout-line$/m);
    assert.match(capBlob, /^child-stderr-line$/m);
    assert.match(capBlob, new RegExp(`^\\[Agent\\] Started on branch sandcastle/20260101-120000-${tagOf(dir)}$`, "m"), "the capture must hold the raw child bytes (teed before the decorator)");
    const ps = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    const orphans = ps.status === 0
      ? ps.stdout.split("\n").filter((l) => l.includes(`sandcastle-20260101-120000-${tagOf(dir)}`) && /tail |sh -c /.test(l))
      : [];
    if (orphans.length > 0) {
      spawnSync("sleep", ["0.5"]);
    }
    const ps2 = spawnSync("ps", ["axo", "args"], { encoding: "utf8" });
    const orphans2 = ps2.status === 0
      ? ps2.stdout.split("\n").filter((l) => l.includes(`sandcastle-20260101-120000-${tagOf(dir)}`) && /tail |sh -c /.test(l))
      : [];
    assert.deepEqual(orphans2, [], "no tail may outlive afk_run_logged's return (a brief unreaped zombie gets one reap window)");
    assert.equal(existsSync(work), false, "afkrunlog_cleanup must remove the work dir (the 130/143 path calls it, not rm -rf)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afkrunlog.sh afk_run_logged passes the child's exit code through untouched", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    for (const [child, want] of [
      ["exit 0", 0],
      ["exit 7", 7],
      ["exit 130", 130],
    ]) {
      const script = `rc=0; afk_run_logged out.log bin/lib/afklog.awk titles.tsv bash -c ${JSON.stringify(child)} || rc=$?; printf 'rc=%s\\n' "$rc"`;
      const r = runAfkrunlogScript(dir, script);
      assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
      assert.match(r.stdout, new RegExp(`^rc=${want}$`, "m"), `stdout:\n${r.stdout}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afkrunlog_echo_since: console-admitted lines only, raw fallback, and silence at zero growth", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      ": > l",
      "afk_run_logged l bin/lib/afklog.awk t true",
      'rsz="$(wc -c <l)"',
      "printf '%s\\n' '✓ ISSUE #4 closed on merge' >> l",
      "printf '%s\\n' 'iteration noise' >> l",
      'out="$(afkrunlog_echo_since l "$rsz")"',
      'printf \'admitted=%s\\n\' "$out"',
      'rsz2="$(wc -c <l)"',
      "printf '%s\\n' 'raw-unknown' >> l",
      'out2="$(afkrunlog_echo_since l "$rsz2")"',
      'printf \'fallback=%s\\n\' "$out2"',
      'out3="$(afkrunlog_echo_since l "$(wc -c <l)")"',
      'printf \'silent=%s\\n\' "$out3"',
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^admitted=✓ ISSUE #4 closed on merge$/m, `stdout:\n${r.stdout}`);
    assert.ok(!r.stdout.includes("admitted=✓ ISSUE #4 closed on merge\niteration"), "the console filter must drop non-signal lines");
    assert.match(r.stdout, /^fallback=raw-unknown$/m, "with no admitted shape the raw chunk must print instead");
    assert.match(r.stdout, /^silent=$/m, "zero growth must print nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 AFKRUNLOG_POLLS=0 keeps the watcher from ever starting the select tail", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log",
      "afkrunlog_cleanup",
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script, { AFKRUNLOG_POLLS: "0" });
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const log = readFileSync(join(dir, ".sandcastle", "logs", "afk.log"), "utf8");
    assert.ok(!log.includes("✓ ISSUE #9"), "no polls means no tail means no banner");
    assert.match(log, new RegExp(`^${pairDecorated(dir).replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}$`, "m"), "the stdout chain still decorates the pair");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#287 afkrunlog_header truncates and writes the deterministic run header; afkrunlog_cleanup is idempotent", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      "printf 'stale\\n' > l",
      "afkrunlog_header l sandcastle:fixture",
      'lines="$(wc -l <l)"',
      'printf \'lines=%s\\n\' "$lines"',
      "afkrunlog_cleanup",
      "afkrunlog_cleanup",
      'printf \'cleanup-ok=%s\\n\' "$?"',
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    const log = readFileSync(join(dir, "l"), "utf8");
    assert.equal(log.split("\n").length - 1, 7, `the header is exactly seven lines — the artifact says it, not the shell's echo (stdout: ${JSON.stringify(r.stdout)} stderr: ${JSON.stringify(r.stderr)})`);
    assert.ok(!log.includes("stale"), "the header must truncate the log");
    assert.match(log, /^▶ AFK RUN — image sandcastle:fixture$/m);
    assert.match(log, /^  started \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{4} · human log: tail -F l \(this file\)$/m);
    assert.match(r.stdout, /^cleanup-ok=0$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2204 characterization: after af_run_logged returns the capture path is readable and holds the run's streams, until afkrunlog_cleanup removes it", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "rc=0",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash child.sh .sandcastle/logs/sandcastle-20260101-120000-abcdef.log || rc=$?",
      'printf \'rc=%s\\n\' "$rc"',
      'cap="$(afkrunlog_errcap)"',
      'printf \'readable=%s\\n\' "$(test -f "$cap" && echo yes || echo no)"',
      'cat "$cap"',
      "afkrunlog_cleanup",
      'printf \'gone=%s\\n\' "$(test -e "$cap" && echo no || echo yes)"',
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script);
    assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=0$/m, `the run's exit code passes through — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^readable=yes$/m, `the capture path the caller holds after the return must name a readable file — the caller owns the end of the lifetime — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^child-stdout-line$/m, `the capture must hold the run's stdout — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^child-stderr-line$/m, `the capture must hold the run's stderr — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^gone=yes$/m, `afkrunlog_cleanup must remove the capture the caller still holds the path of — stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2204 the capture handoff is the declared module interface: afkrunlog_errcap names the output, valid until afkrunlog_cleanup, cleared by it", () => {
  const dir = makeAfkrunlogSandbox();
  try {
    const script = [
      "afkrunlog_header .sandcastle/logs/afk.log sandcastle:fixture",
      "rc=0",
      "afk_run_logged .sandcastle/logs/afk.log bin/lib/afklog.awk .sandcastle/logs/titles.tsv bash -c 'printf \"fail-out\\n\"; printf \"fail-err\\n\" >&2; exit 3' || rc=$?",
      'printf \'rc=%s\\n\' "$rc"',
      'cap="$(afkrunlog_errcap)"',
      'printf \'readable=%s\\n\' "$(test -f "$cap" && echo yes || echo no)"',
      'cat "$cap"',
      "afkrunlog_cleanup",
      'printf \'cleared=%s\\n\' "$(afkrunlog_errcap)"',
      'printf \'gone=%s\\n\' "$(test -e "$cap" && echo no || echo yes)"',
      "",
    ].join("\n");
    const r = runAfkrunlogScript(dir, script);
    assert.equal(r.status, 0, `the interface must exist for the caller to use — stderr:\n${r.stderr}`);
    assert.match(r.stdout, /^rc=3$/m, `a failing command's exit code passes through untouched — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^readable=yes$/m, `the declared output must name a readable file after the return — the caller owns the end of the lifetime — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^fail-out$/m, `the declared output must hold the failing run's stdout — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^fail-err$/m, `the declared output must hold the failing run's stderr — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^cleared=$/m, `afkrunlog_cleanup must clear the declared output — stdout:\n${r.stdout}`);
    assert.match(r.stdout, /^gone=yes$/m, `afkrunlog_cleanup must remove the file the declared output named — stdout:\n${r.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2022 the decorator hands the kernel one write per record — text and newline in a single printf segment", () => {
  const awklog = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afklog.awk");
  const src = readFileSync(awklog, "utf8");
  const emits = src.match(/printf [^\n]*/g) ?? [];
  assert.equal(emits.length, 3, `the decorator's record emits are enumerated here: ${JSON.stringify(emits)}`);
  for (const emit of emits) {
    assert.ok(
      /printf "%s", .+ "\\n"; fflush\(\)/.test(emit),
      `the record and its newline travel together — under -W interactive mawk writes each printf segment as its own write, and both tee chains share one log pipe, so a split emit lets the neighbour chain land inside the record: ${emit}`,
    );
  }
});
