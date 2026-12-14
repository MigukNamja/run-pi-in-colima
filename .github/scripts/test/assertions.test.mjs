/**
 * Seam: .github/scripts/assertions-gate.mjs — the lexical assertion floor on
 * changed test files (#648, the gates.md row "assertions"). A test()/it()
 * block the branch's diff touches whose body carries no assertion is the one
 * failure class every other gate passes: the census pins refuse a missing file
 * and a missing reference, and a block that only calls a helper is green. The
 * gate refuses exactly that — a direct assertion token, a same-file helper
 * whose body asserts (resolved, not name-matched), a vetted hash-pinned
 * helper, or an allowlisted body satisfy it; anything else in scope is named
 * by file, line and title and refuses the run. These tests pin the lexer's
 * decisions (strings, comments, templates and regexes are masked before the
 * assertion scan, so a masked `assert` is invisible and a `{` in a string
 * cannot unbalance the brace walk), the diff's scope rule (a deletion-only
 * hunk anchors at its +c line, a pure rename is out of scope, an untouched
 * block is out of scope), the four escape hatches and their refusal reasons,
 * and the loud failure of unparsable input — plus the wiring contract that
 * makes the gate a push-gate step.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskJs, extractBlocks, assertBalanced, hasAssertionToken, helperAsserts, helperCallsIn, parseHunks, blockInScope, UnparsableError } from "../../../.github/scripts/assertions-gate.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";
const ROOT = join(import.meta.dirname, "..", "..", "..");
const GATE = join(ROOT, ".github", "scripts", "assertions-gate.mjs");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
const HOOK = join(ROOT, ".githooks", "pre-push");
const normText = (s) => s.replace(/\s+/g, " ").trim();
const sha256Hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function gate(args, cwd, env = {}) {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", out: `${r.stdout || ""}${r.stderr || ""}` };
}

function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "assertions-"));
  try {
    const g = (words) => {
      const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
      return r.stdout;
    };
    g(["init", "-q", "-b", "main"]);
    g(["config", "user.email", "test@example.com"]);
    g(["config", "user.name", "Test"]);
    g(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(dir, "covered.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a covered block", () => {\n  assert.equal(1, 1);\n});\n');
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    cpTree(join(ROOT, ".github", "scripts", "assertions-vetted.json"), join(dir, ".github", "scripts", "assertions-vetted.json"));
    cpTree(join(ROOT, ".github", "scripts", "assertions-allowlist.json"), join(dir, ".github", "scripts", "assertions-allowlist.json"));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "base"]);
    g(["checkout", "-q", "-b", "feature"]);
    return fn(dir, g);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const change = (dir, g, file, body) => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), body);
  g(["add", "-A"]);
  g(["commit", "-q", "-m", `change ${file}`]);
};

test("#648: a block in scope with no assertion is refused, named by file, line and title with the rule that would satisfy it", () => {
  withRepo((dir, g) => {
    change(dir, g, "added.test.mjs", 'import { test } from "node:test";\ntest("asserts nothing", () => {\n  const x = 1;\n});\n');
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED added\.test\.mjs:2 — "asserts nothing"/);
    assert.match(r.stdout, /no assertion token in the block/);
    assert.match(r.stdout, /assertion call \(assert\.ok\(…\)\/expect\(…\)\/t\.assert\)/);
    assert.match(r.stdout, /assertions-vetted\.json/);
    assert.match(r.stdout, /assertions-allowlist\.json/);
  });
});

test("#648: every direct assertion shape passes — assert family, expect(, the node:test context's t.assert", () => {
  withRepo((dir, g) => {
    change(dir, g, "shapes.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("assert.ok", () => { assert.ok(true); });',
      'test("assert.equal with a space", () => { assert . equal(1, 1); });',
      'test("bare expect", () => { expect(1).toBe(1); });',
      'test("context t", async (t) => { t.assert.equal(1, 1); });',
      'test("t.assert.ok", async (t) => { await t.assert.ok(true); });',
      "",
    ].join("\n"));
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /5 in-scope block\(s\) across 1 changed test file\(s\)/);
  });
});

test("#648: a helper exemption resolves, it does not name-match — the chain to the assertion is the verdict", () => {
  withRepo((dir, g) => {
    change(dir, g, "helper.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      "function assertRowServed(row) {",
      "  assert.equal(row.status, 200);",
      "}",
      'test("the documented row is served", () => {',
      "  assertRowServed({ status: 200 });",
      "});",
      "",
    ].join("\n"));
    const masked = maskJs(readFileSync(join(dir, "helper.test.mjs"), "utf8"));
    const block = extractBlocks(masked, readFileSync(join(dir, "helper.test.mjs"), "utf8"))[0];
    const chain = helperAsserts(helperCallsIn(masked.slice(block.startIdx, block.endIdx)), masked, 0, new Set());
    assert.deepEqual(chain, ["assertRowServed"], "the verdict names the helper that carries the assertion");
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
  });
});

test("#648: an assertion spelled only inside a comment or a string is a refusal, not a pass", () => {
  withRepo((dir, g) => {
    change(dir, g, "masked.test.mjs", [
      'import { test } from "node:test";',
      'test("asserts nothing", () => {',
      "  // assert.ok(true);",
      '  const s = "assert.equal(1, 1)";',
      "  /* expect(1).toBe(1) */",
      "  const msg = `t.assert.ok(x)`;",
      "  const x = 1;",
      "});",
      "",
    ].join("\n"));
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED masked\.test\.mjs:2/);
  });
});

test("#648: nested and awaited blocks are blocks — an uncovered nested block is refused, a covered one passes", () => {
  withRepo((dir, g) => {
    change(dir, g, "nested.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'await test("outer", async () => {',
      "  assert.ok(true);",
      '  await test("inner covered", async () => {',
      "    assert.ok(true);",
      "  });",
      "});",
      "",
    ].join("\n"));
    const covered = gate(["--base", "main"], dir);
    assert.equal(covered.status, 0, covered.out);
    assert.match(covered.stdout, /2 in-scope block\(s\) across 1 changed test file\(s\)/);
    change(dir, g, "nested2.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'await test("outer", async () => {',
      "  assert.ok(true);",
      '  await test("inner bare", () => {',
      "    const x = 1;",
      "  });",
      "});",
      "",
    ].join("\n"));
    const bare = gate(["--base", "main"], dir);
    assert.equal(bare.status, 1, bare.out);
    assert.match(bare.stdout, /REFUSED nested2\.test\.mjs:5 — "inner bare"/);
  });
});

test("#648: a brace or paren inside a string cannot unbalance the block walk", () => {
  withRepo((dir, g) => {
    change(dir, g, "braces.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("braces in strings", () => {',
      '  const s = "{ ( } ) [ ]";',
      "  const t = `template ${`nested`} brace } {`;",
      "  const re = /[)}{]/;",
      "  assert.ok(s && t && re);",
      "});",
      "",
    ].join("\n"));
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
  });
});

test("#648: a pre-existing assertion-free block the diff does not touch stays out of scope", () => {
  withRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "mixed.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("covered", () => {',
      "  assert.ok(true);",
      "});",
      'test("bare from the start", () => {',
      "  const x = 1;",
      "});",
      "",
    ].join("\n"));
    g(["checkout", "-q", "-b", "clean"]);
    change(dir, g, "mixed.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("covered", () => {',
      "  assert.ok(true);",
      "});",
      'test("bare from the start", () => {',
      "  const x = 1;",
      "});",
      'test("newly covered", () => {',
      "  assert.equal(2, 2);",
      "});",
      "",
    ].join("\n"));
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /1 in-scope block\(s\) across 1 changed test file\(s\)/);
  });
});

test("#648: an assertion-free block outside *.test.mjs is nobody's refusal", () => {
  withRepo((dir, g) => {
    change(dir, g, "src/plain.mjs", 'import { test } from "node:test";\ntest("asserts nothing", () => {\n  const x = 1;\n});\n');
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /0 in-scope block\(s\) across 0 changed test file\(s\), no flagged block/);
  });
});

test("#648: deleting a block's only assertion is in scope — the deletion-only hunk anchors at its +c line", () => {
  withRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "delete.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("keeps its assertion", () => {',
      "  const x = 1;",
      "  assert.equal(x, 1);",
      "});",
      "",
    ].join("\n"));
    g(["checkout", "-q", "-b", "strip"]);
    writeFileSync(join(dir, "delete.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("keeps its assertion", () => {\n  const x = 1;\n});\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "strip the assertion"]);
    const diff = spawnSync("git", ["diff", "-U0", "--no-color", "-M", "main..HEAD", "--", "delete.test.mjs"], { cwd: dir, encoding: "utf8" }).stdout;
    assert.match(diff, /\+4,0 @@/, "the strip is a deletion-only hunk (d = 0)");
    const hunks = parseHunks(diff).get("delete.test.mjs").hunks;
    assert.deepEqual(hunks, [{ c: 4, d: 0 }], "the anchor is the +c line of the deletion-only hunk");
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED delete\.test\.mjs:3 — "keeps its assertion"/);
  });
});

test("#648: a pure rename carries no content hunks and is out of scope; a moved block with edits is judged", () => {
  withRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "renamed.test.mjs", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("covered", () => {\n  assert.ok(true);\n});\n');
    g(["checkout", "-q", "-b", "renamer"]);
    g(["mv", "renamed.test.mjs", "moved.test.mjs"]);
    g(["commit", "-q", "-m", "rename only"]);
    const diff = spawnSync("git", ["diff", "-U0", "--no-color", "-M", "main..HEAD"], { cwd: dir, encoding: "utf8" }).stdout;
    const files = parseHunks(diff);
    assert.deepEqual(files.get("moved.test.mjs").hunks, [], "a pure rename emits no hunks under -M");
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /0 in-scope block\(s\)/);
    g(["mv", "moved.test.mjs", "moved2.test.mjs"]);
    writeFileSync(join(dir, "moved2.test.mjs"), 'import { test } from "node:test";\ntest("covered", () => {\n  const x = 1;\n});\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "rename and strip"]);
    const stripped = gate(["--base", "main"], dir);
    assert.equal(stripped.status, 1, stripped.out);
    assert.match(stripped.stdout, /REFUSED moved2\.test\.mjs:2/);
  });
});

test("#648: a helper whose body asserts nothing is refused by name — a no-op helper satisfies nothing", () => {
  withRepo((dir, g) => {
    change(dir, g, "noop.test.mjs", [
      'import { test } from "node:test";',
      "function assertRowServed(row) {",
      "  row.served = true;",
      "}",
      'test("the documented row is served", () => {',
      "  assertRowServed({});",
      "});",
      "",
    ].join("\n"));
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED noop\.test\.mjs:5/);
    assert.match(r.stdout, /its call\(s\) assertRowServed resolve to no assertion in this file/);
  });
});

test("#648: an allowlist entry whose hash matches the normalized body passes; a stale hash is refused", () => {
  withRepo((dir, g) => {
    change(dir, g, "listed.test.mjs", 'import { test } from "node:test";\ntest("asserts nothing, deliberately", () => {\n  const x = 1;\n});\n');
    const text = readFileSync(join(dir, "listed.test.mjs"), "utf8");
    const masked = maskJs(text);
    const block = extractBlocks(masked, text).find((b) => b.title.includes("deliberately"));
    const hash = sha256Hex(normText(text.slice(block.startIdx, block.endIdx)));
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), JSON.stringify([{ hash, because: "the fixture's deliberate block" }], null, 2));
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), "[]\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "list the block"]);
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), JSON.stringify([{ hash: sha256Hex("stale"), because: "stale" }], null, 2));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "stale the entry"]);
    const stale = gate(["--base", "main"], dir);
    assert.equal(stale.status, 1, stale.out);
    assert.match(stale.stdout, /REFUSED listed\.test\.mjs:2/);
  });
});

test("#648: a vetted helper passes once, and any edit to the helper's file breaks the pin until it is re-vetted", () => {
  withRepo((dir, g) => {
    writeFileSync(join(dir, "rowhelpers.mjs"), 'import assert from "node:assert/strict";\nexport function assertRowServed(row) {\n  assert.equal(row.status, 200);\n}\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "the helper module"]);
    const helperSha = sha256Hex(spawnSync("git", ["show", "HEAD:rowhelpers.mjs"], { cwd: dir, encoding: "utf8" }).stdout);
    mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), JSON.stringify([{ file: "rowhelpers.mjs", name: "assertRowServed", sha256: helperSha, because: "the fixture's vetted helper" }], null, 2));
    writeFileSync(join(dir, ".github", "scripts", "assertions-allowlist.json"), "[]\n");
    change(dir, g, "vetted.test.mjs", 'import { test } from "node:test";\nimport { assertRowServed } from "./rowhelpers.mjs";\ntest("the documented row is served", () => {\n  assertRowServed({ status: 200 });\n});\n');
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    writeFileSync(join(dir, "rowhelpers.mjs"), 'import assert from "node:assert/strict";\nexport function assertRowServed(row) {\n  assert.equal(row.status, 201);\n}\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "edit the helper"]);
    const stale = gate(["--base", "main"], dir);
    assert.equal(stale.status, 1, stale.out);
    assert.match(stale.stdout, /REFUSED vetted\.test\.mjs:3/);
    assert.match(stale.stdout, /content changed since vetting \(sha256 mismatch\) — re-vet the entry/);
    writeFileSync(join(dir, "rowhelpers.mjs"), "export function assertRowServed(row) {\n  row.served = true;\n}\n");
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "gut the helper"]);
    const guttedSha = sha256Hex(spawnSync("git", ["show", "HEAD:rowhelpers.mjs"], { cwd: dir, encoding: "utf8" }).stdout);
    writeFileSync(join(dir, ".github", "scripts", "assertions-vetted.json"), JSON.stringify([{ file: "rowhelpers.mjs", name: "assertRowServed", sha256: guttedSha, because: "re-vetted against the gutted body" }], null, 2));
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "re-vet against the gutted body"]);
    const gutted = gate(["--base", "main"], dir);
    assert.equal(gutted.status, 1, gutted.out);
    assert.match(gutted.stdout, /no assertion token in its body in rowhelpers\.mjs/, "a re-vetted entry whose target stopped asserting is still refused");
  });
});

test("#648: unparsable input fails loudly — an unbalanced file is a refusal that names the line, never a pass", () => {
  withRepo((dir, g) => {
    assert.throws(() => maskJs('const s = "unclosed;\nconst x = 1;\n'), UnparsableError, "an unterminated string is refused at its line, not silently lexed");
    assert.throws(() => assertBalanced(maskJs('const a = (1 + 2;\n')), UnparsableError, "an unbalanced paren is refused");
    change(dir, g, "broken.test.mjs", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("unbalanced", () => {\n  assert.ok((1;\n});\n');
    const r = gate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /UNPARSABLE broken\.test\.mjs:\d+/);
    assert.ok(!/no flagged block/.test(r.stdout), "an unparsable file is never reported as a clean scan");
    const text = readFileSync(join(dir, "broken.test.mjs"), "utf8");
    assert.throws(() => assertBalanced(maskJs(text)), UnparsableError, "the unbalance survives masking — a regex cannot hide it");
  });
});

test("#648: the CLI's exit contract — 2 for usage and an unresolvable base, never a green lie", () => {
  withRepo((dir) => {
    const usage = gate([], dir);
    assert.equal(usage.status, 2, usage.out);
    assert.match(usage.stderr, /usage: node \.github\/scripts\/assertions-gate\.mjs --base <ref>/);
    const unknown = gate(["--bogus", "x"], dir);
    assert.equal(unknown.status, 2, unknown.out);
    const badref = gate(["--base", "no-such-ref"], dir);
    assert.equal(badref.status, 2, badref.out);
    assert.match(badref.stderr, /the scan could not run/);
  });
});

test("#648: the wiring — the mirror's step list, dispatch arm, hint and the push gate's step list carry the floor", () => {
  const verify = readFileSync(VERIFY, "utf8");
  const step = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const hints = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "hints.sh"), "utf8");
  assert.match(verify, /STEPS=\(deps comments secrets assertions padding docscope zanityledger agentsbudget health ccn filelength zanity prefixgroup depgraph reachability complexity suite soft\)/, "the step sits with the other static analyzers, after secrets");
  assert.match(verify, /assertions\) step_assertions ;;/, "the dispatch arm exists");
  assert.match(step, /step_assertions\(\) \{\n  command -v node >\/dev\/null 2>&1 \|\| return 3\n  node \.github\/scripts\/assertions-gate\.mjs --base "\$BASE"\n\}/, "the step runs the scanner over the pinned base; a missing node is a loud skip the --strict hinge turns into a FAIL");
  assert.match(hints, /assertions\) printf '%s\\n' "install node \(the assertion floor's runtime\)"/, "the hint names the missing tool");
  const hook = readFileSync(HOOK, "utf8");
  assert.match(hook, /GATE_STEPS=\(comments secrets assertions padding docscope zanityledger agentsbudget ccn filelength zanity depgraph complexity suite soft\)/, "the push gate runs the floor after secrets");
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only assertions/, "npm run gate is the push gate's command");
});
