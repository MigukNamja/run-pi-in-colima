import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const GATE_DIR = "vito/cezar";
const files = [join(GATE_DIR, "cezar-gate.sh"), ...readdirSync(join(GATE_DIR, "lib")).filter((f) => /^gate-.*\.sh$/.test(f)).map((f) => join(GATE_DIR, "lib", f))];
const gateText = files.map((f) => readFileSync(f, "utf8")).join("\n");
const yaml = readFileSync(join(GATE_DIR, "afk-ticket.yaml"), "utf8");

const KEY_PARTS = {
  "tree hash": /\^\{tree\}|write-tree|git ls-tree|git hash-object/,
  "script-snapshot hash": /tmp\/trusted/,
  lockfile: /package-lock\.json/,
  "node version": /node (-v|--version)|process\.version/,
  "gate environment": /CEZAR_GATE_|\benv\b/,
};

const CACHE_KEY_DEF = /^\s*(?:local\s+)?\w*(?:cache_?key|cachekey|result_?cache|verdict_?cache|gate_?cache)\w*=/im;

function missingKeyParts(text) {
  const def = text.split("\n").filter((l) => CACHE_KEY_DEF.test(l)).join("\n");
  if (!def) return [];
  const body = text.split("\n").slice(text.split("\n").findIndex((l) => CACHE_KEY_DEF.test(l))).join("\n");
  return Object.entries(KEY_PARTS).filter(([, re]) => !re.test(body)).map(([name]) => name);
}

test("every landing gate step runs the tmp/trusted snapshot, never the editable worktree script", () => {
  const cmds = [...yaml.matchAll(/cezar-(?:gate|repair)\.sh/g)];
  assert.ok(cmds.length > 0, "no gate invocations found in afk-ticket.yaml");
  for (const line of yaml.split("\n").filter((l) => /cezar-(?:gate|repair)\.sh/.test(l) && /command:/.test(l))) {
    assert.match(line, /bash tmp\/trusted\/vito\/cezar\/cezar-(?:gate|repair)\.sh/, line);
    assert.doesNotMatch(line, /bash (?:\.\/)?vito\/cezar\//, line);
  }
  assert.match(yaml, /git archive "\$b" afk-run\/src vito\/cezar \| tar -x -C tmp\/trusted/);
  assert.match(yaml, /git merge-base/);
});

test("the trusted snapshot is cut from the fork point, not from HEAD or the worktree", () => {
  const snap = yaml.split("\n").find((l) => l.includes("git archive"));
  assert.ok(snap, "no snapshot step");
  assert.doesNotMatch(snap, /git archive (HEAD|"?\$\(git rev-parse HEAD\))/);
  assert.match(snap, /tmp\/fork\.sha/);
});

test("no gate is skipped on the strength of an agent's verify result", () => {
  assert.doesNotMatch(gateText, /(?:cat|read|source|\.|grep|test|\[ -[fsr]) [^\n]*verify-[\w$*{}-]*\.log/, "gate reads a verify log");
  assert.doesNotMatch(gateText, /verify[-_ ]?(?:ok|passed|pass|stamp|marker|result)/i);
  assert.doesNotMatch(gateText, /(?:skip|already)[-_ ]?(?:verified|passed)/i);
  for (const l of gateText.split("\n").filter((x) => /\b(?:return 0|exit 0)\b/.test(x))) assert.doesNotMatch(l, /verify/i, l);
});

test("the gate's own verify run is not reused as an agent verdict: logs go to scratch, outside the tree", () => {
  assert.match(gateText, /VERIFY_LOG="\$\(gate_tmp\)\/verify-/);
});

test("any gate cache key includes tree hash, script-snapshot hash, lockfile, node version and gate environment", () => {
  assert.deepEqual(missingKeyParts(gateText), []);
});

test("the cache-key checker rejects an incomplete key and accepts a complete one", () => {
  assert.deepEqual(missingKeyParts('cache_key="$(git rev-parse HEAD)"').sort(), ["gate environment", "lockfile", "node version", "script-snapshot hash", "tree hash"].sort());
  const full = 'cache_key="$(git rev-parse HEAD^{tree} $(find tmp/trusted -type f | sort | xargs sha256sum) package-lock.json $(node --version) $(env | grep CEZAR_GATE_))"';
  assert.deepEqual(missingKeyParts(full), []);
});
