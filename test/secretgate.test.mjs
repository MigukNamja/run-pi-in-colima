// Seam: the installer's secret-literal gate (issue #40, M10) — extracted to
// bin/lib/secretgate.sh, sourced by bin/init-repo.sh, so it is exercisable
// offline: pure text files in a temp dir, no keys.
//
// Spec, independent of the implementation — spec §8: generated files
// (main.mts, both Dockerfiles, tui.mts) must contain no key material, and
// the gate fails closed (die → provisioning aborted):
//   - REAL key-shaped literals must still trip it (positive tests): OpenAI
//     sk- keys — legacy `sk-<alnum>` AND the modern `sk-proj-` /
//     `sk-svcacct-` shapes (GreenPT is OpenAI-compatible, so these are the
//     most likely real leaks) — GitHub `ghp_` / `github_pat_`, Slack
//     `xoxb/a/p-`, AWS `AKIA…`.
//   - PROSE must NOT trip it (negative tests): the old unanchored pattern
//     matched incidental substrings — any word ending in "sk-" followed by
//     8+ alphanumerics (e.g. `risk-12345678`) hard-failed provisioning with
//     "SECRET LITERAL detected". The prefix must carry a word-START
//     boundary, written as the portable `[[:<:]]` (GNU and BSD grep both
//     support it; `\b` is not portable to BSD).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "secretgate.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");

function literalIn(content) {
  const dir = mkdirSync(join(tmpdir(), "secretgate-"), { recursive: true });
  const f = join(dir, "generated.mts");
  writeFileSync(f, content);
  try {
    return spawnSync("bash", ["-c", 'source "$LIB" && secret_literal_in "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- negatives: prose must never trip the gate (M10 false positives) ----

test("negative: the reported fragment 'risk-12345678' does not trip the gate", () => {
  const r = literalIn("There is a risk-12345678 that this line fails.\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

test("negative: words ending in sk- followed by long alnum runs stay prose", () => {
  const r = literalIn("task-12345678 desk-12345678 whisk-12345678 risk-123456789012345678901234\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

test("negative: prefix glued inside a word run has no word-start boundary", () => {
  const r = literalIn("hash a1b2c3ghp_d4e5f6g7 is not a token\n");
  assert.equal(r.status, 1, `gate tripped on glued text: ${r.stderr}`);
});

test("negative: prefix without enough key material after it stays prose", () => {
  const r = literalIn("use ghp_ tokens and AKIA-style creds — never paste them\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

// --- positives: real key-shaped literals still trip the gate ------------

test("positive: legacy OpenAI shape sk-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-abcdefgh1234";\n');
  assert.equal(r.status, 0, "gate must trip on sk-abcdefgh1234");
});

test("positive: modern OpenAI shape sk-proj-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-proj-T3BlbkFJ123456";\n');
  assert.equal(r.status, 0, "gate must trip on sk-proj-T3BlbkFJ123456");
});

test("positive: modern OpenAI shape sk-svcacct-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-svcacct-T3BlbkFJ123456";\n');
  assert.equal(r.status, 0, "gate must trip on sk-svcacct-T3BlbkFJ123456");
});

test("positive: GitHub ghp_ token trips the gate", () => {
  const r = literalIn('token: "ghp_0123456789abcdef"\n');
  assert.equal(r.status, 0, "gate must trip on ghp_0123456789abcdef");
});

test("positive: fine-grained GitHub github_pat_ token trips the gate", () => {
  const r = literalIn('token: "github_pat_ABCDEFGH_12345678"\n');
  assert.equal(r.status, 0, "gate must trip on github_pat_ABCDEFGH_12345678");
});

test("positive: Slack xoxb token trips the gate", () => {
  const r = literalIn('token: "xoxb-123456789-abc"\n');
  assert.equal(r.status, 0, "gate must trip on xoxb-123456789-abc");
});

test("positive: AWS AKIA access key id trips the gate", () => {
  const r = literalIn('aws_access_key_id = AKIAIOSFODNN7EXAMPLE\n');
  assert.equal(r.status, 0, "gate must trip on AKIAIOSFODNN7EXAMPLE");
});

test("positive: a missing file is not an error and does not trip the gate", () => {
  const r = spawnSync("bash", ["-c", 'source "$LIB" && secret_literal_in "/nonexistent/file.mts"', "x"], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
  assert.equal(r.status, 1, "missing file must be skipped, not fatal");
});

// --- wiring: installer sources the lib, the gate stays fail-closed ------

test("installer sources the lib, drops the inline unanchored grep, keeps the die", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/secretgate\.sh"$/m, "installer must source bin/lib/secretgate.sh");
  assert.match(src, /if secret_literal_in "\$f"; then/, "the gate wrapper must classify via the lib");
  assert.ok(
    !src.includes("sk-[A-Za-z0-9]{8}|ghp_"),
    "the old inline unanchored grep pattern must be gone",
  );
  assert.match(src, /SECRET LITERAL detected in \$f/, "the fail-closed die must remain");
});

test("the gate pattern uses a portable word-start boundary (no GNU-only \\b, no BSD-only [[:<:]])", () => {
  const lib = readFileSync(LIB, "utf8");
  const grepLine = lib.split("\n").find((l) => l.trim().startsWith("grep -Eq"));
  assert.ok(grepLine, "the matcher must grep with the boundary pattern");
  assert.ok(grepLine.includes("(^|[^A-Za-z0-9_])"), "the pattern must anchor with plain POSIX ERE — portable across GNU and BSD grep");
  assert.ok(!grepLine.match(/\\bsk-/), "\\b is not portable to BSD grep");
  assert.ok(!grepLine.includes("[[:<:]]"), "[[:<:]] is BSD-only (GNU grep: Invalid character class name)");
});

test("the gate still scans both generated-file sets (AFK + interactive call sites)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /secret_literal_gate "\$AFK_DF" "\$AFK_MAIN" \.sandcastle\/prompt\.md bin\/afk\.sh/, "AFK slice gate call site must remain");
  assert.match(src, /secret_literal_gate "\$DF" \.sandcastle\/tui\.mts/, "interactive slice gate call site must remain");
});
