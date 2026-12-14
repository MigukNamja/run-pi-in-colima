import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const VERDICTS = resolve(ROOT, "bin", "lib", "verdicts.sh");
const SECRETGATE = resolve(ROOT, "bin", "lib", "secretgate.sh");
const MANIFEST = resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
const SOURCED = ["bin/init-repo.sh", "bin/afk.sh", "bin/tui.sh", "bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"];
const ESCAPES = "\u001b[31mERROR:\u001b[0m ";
const LAUNCHER_GUARD = /^source bin\/lib\/verdicts\.sh 2>\/dev\/null \\\n {2}\|\| \{[^\n]*>&2; exit 1; \}$/m;
const GUARDS = {
  "bin/init-repo.sh": /^source "\$SCRIPT_DIR\/lib\/verdicts\.sh" \|\| \{[^\n]*>&2; exit 1; \}$/m,
  "bin/afk.sh": LAUNCHER_GUARD,
  "bin/tui.sh": LAUNCHER_GUARD,
  "bin/lib/slice/tpl/afk.sh.tpl": LAUNCHER_GUARD,
  "bin/lib/slice/tpl/tui.sh.tpl": LAUNCHER_GUARD,
};

const shippedEntries = () =>
  [...readFileSync(MANIFEST, "utf8").match(/^SHIPMANIFEST_ENTRIES=\(([\s\S]*?)^\)/m)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

const refuse = (setup) =>
  spawnSync("bash", ["-c", `set -euo pipefail\nsource "$VERDICTS"\nsource "$SECRETGATE"\n${setup}`], {
    encoding: "utf8",
    env: { ...process.env, VERDICTS, SECRETGATE },
  });

test("#2069: a library refusing under a launcher exits the code production emits — 1, not 7 and not 127", () => {
  const dir = mkdtempSync(join(tmpdir(), "verdicts-"));
  try {
    const leaky = join(dir, "leaky.sh");
    writeFileSync(leaky, `token ghp_${"abcdefgh12"}\n`);
    const r = refuse(`secret_literal_gate ${JSON.stringify(leaky)}`);
    assert.equal(r.status, 1, `the production refusal must be status 1: ${r.stderr}`);
    assert.ok(r.stderr.startsWith(ESCAPES), `the refusal must carry the one red ERROR: prefix the launchers already print — got ${JSON.stringify(r.stderr)}`);
    assert.match(r.stderr, /SECRET LITERAL detected in .*leaky\.sh/);
    assert.equal(r.stdout, "", "the refusal goes to stderr and nothing to stdout");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2069: the refusal verb owns its escapes — a launcher that defines no colour variable still prints the launcher's red", () => {
  const r = spawnSync("bash", ["-c", 'set -euo pipefail\nsource "$VERDICTS"\ndie "plain message"'], {
    encoding: "utf8",
    env: { ...process.env, VERDICTS },
  });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `${ESCAPES}plain message\n`);
});

test("#2069: every entry point and template sources the owner behind a guard, and none invents its own die", () => {
  for (const rel of SOURCED) {
    const src = readFileSync(resolve(ROOT, rel), "utf8");
    assert.ok(GUARDS[rel].test(src), `${rel} must source bin/lib/verdicts.sh behind a missing-module guard — an unguarded source of an absent module is the 127-and-continue fail-open`);
    assert.ok(!/^die\(\)/m.test(src), `${rel} must not define die itself — one owner, one spelling`);
  }
});

test("#2069: the module ships with the launchers, so a provisioned repo receives it", () => {
  assert.ok(shippedEntries().includes("bin/lib/verdicts.sh"), "bin/lib/verdicts.sh must be in SHIPMANIFEST_ENTRIES — a module the launchers source but nothing ships turns every launch into the fail-open this ticket closes");
});

test("#2069: no shell under bin/ redefines the verb at column 0, so nothing a launcher sources can shadow the owner", () => {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".sh") && p !== VERDICTS && /^die\(\)/m.test(readFileSync(p, "utf8"))) offenders.push(relative(ROOT, p));
    }
  };
  walk(resolve(ROOT, "bin"));
  assert.deepEqual(offenders, [], "bin/lib/verdicts.sh must stay the only owner: a sourced module defining die at column 0 replaces it for the rest of the launch, and every later refusal loses the ERROR: prefix. afksync.sh's CLI-local die is indented and gated on BASH_SOURCE == $0, so a launcher sourcing it never defines it");
});

test("#2069: afksync's CLI-local die stays — it is not a library verb", () => {
  const src = readFileSync(resolve(ROOT, "bin", "lib", "afksync.sh"), "utf8");
  assert.match(src, /^if \[\[ "\$\{BASH_SOURCE\[0\]\}" == "\$0" \]\]; then\n {2}die\(\) \{/m, "afksync.sh's die exists only when afksync runs as its own CLI; the ticket scoped to the launchers' verb and left it alone");
});
