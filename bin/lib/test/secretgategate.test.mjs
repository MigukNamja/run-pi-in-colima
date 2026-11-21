import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "secretgate.sh");

function run(fn, files) {
  const dir = mkdtempSync(join(tmpdir(), "secretgategate-"));
  try {
    const paths = files.map(([name, body]) => {
      const p = join(dir, name);
      if (body !== null) writeFileSync(p, body);
      return p;
    });
    const script = `die() { echo "DIED: $*"; exit 7; }; source "$LIB" && ${fn} "$@"`;
    return spawnSync("bash", ["-c", script, "x", ...paths], { encoding: "utf8", env: { ...process.env, LIB } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const dashes = "-".repeat(5);
const header = (kind) => `${dashes}BEGIN ${kind} PRIVATE KEY${dashes}`;
const KEY = `${header("OPENSSH")}\nabc\n`;

test("private key: a BEGIN header line trips the matcher", () => {
  assert.equal(run("private_key_literal_in", [["k", KEY]]).status, 0);
});

test("private key: an indented or prose mention stays clean", () => {
  assert.equal(run("private_key_literal_in", [["k", `  ${header("RSA")}\n`]]).status, 1);
  assert.equal(run("private_key_literal_in", [["k", "see BEGIN RSA PRIVATE KEY docs\n"]]).status, 1);
});

test("private key: a missing file is not an error", () => {
  assert.equal(run("private_key_literal_in", [["absent", null]]).status, 1);
});

test("gate: clean files pass silently", () => {
  const r = run("secret_literal_gate", [["a", "apiKey: process.env.X\n"], ["b", "hello\n"]]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("gate: a token literal dies naming the file", () => {
  const r = run("secret_literal_gate", [["a", "x\n"], ["leaky", `token ghp_${"abcdefgh12"}\n`]]);
  assert.equal(r.status, 7);
  assert.match(r.stdout, /SECRET LITERAL detected in .*leaky/);
});

test("gate: a private key dies with the key message", () => {
  const r = run("secret_literal_gate", [["pem", KEY]]);
  assert.equal(r.status, 7);
  assert.match(r.stdout, /PRIVATE KEY detected in .*pem/);
});

test("the shell-level suite secretgate_test.sh passes", () => {
  const r = spawnSync("bash", [resolve(import.meta.dirname, "..", "..", "..", "test", "e2e", "secretgate_test.sh")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
