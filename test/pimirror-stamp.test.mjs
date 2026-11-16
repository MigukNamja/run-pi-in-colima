import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";

const ROOT = resolve(import.meta.dirname, "..");

const INPUTS = {
  PIMIRROR_TPL_SHA_DOCKERFILE: [
    "bin/lib/tpl/Dockerfile.tpl",
    "tui-run/src/pipatch-cli.mjs",
    "bin/lib/tpl/ghfetch.sh.tpl",
    "bin/lib/tpl/gitcred.sh.tpl",
    "bin/lib/tpl/tstrial.sh.tpl",
    "bin/lib/tpl/hold.sh.tpl",
    "bin/lib/tpl/piwork.sh.tpl",
    "bin/lib/tpl/gitleaks.tpl",
  ],
  PIMIRROR_TPL_SHA_DOCKERFILE_AFK: [
    "bin/lib/tpl/Dockerfile.afk.tpl",
    "bin/lib/tpl/ghfetch.sh.tpl",
    "bin/lib/tpl/gitcred.sh.tpl",
  ],
};

function sandboxRoot() {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-stamp-"));
  const files = new Set(Object.values(INPUTS).flat());
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(join(ROOT, f), join(dir, f));
  }
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpSync(join(ROOT, "bin", "lib", "pimirror.sh"), join(dir, "bin", "lib", "pimirror.sh"));
  cpSync(join(ROOT, "bin", "lib", "pimirrorlib"), join(dir, "bin", "lib", "pimirrorlib"), { recursive: true });
  return dir;
}

function independentSha(root, files) {
  return createHash("sha256").update(Buffer.concat(files.map((f) => readFileSync(join(root, f))))).digest("hex");
}

function probe(root, extra = "") {
  return spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(join(root, "bin", "lib", "pimirror.sh"))}\n${extra}\nprintf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`], { encoding: "utf8" });
}

test("the render stamps are derived from the template and its baked payloads, with no constant to maintain", () => {
  const root = sandboxRoot();
  try {
    const r = probe(root);
    assert.equal(r.status, 0, r.stderr);
    const [df, afk] = r.stdout.split("\n");
    assert.equal(df, independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE));
    assert.equal(afk, independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("editing the template or one baked payload byte changes the stamp with no edit to pimirror.sh", () => {
  const root = sandboxRoot();
  try {
    const before = probe(root).stdout.split("\n");
    appendTo(root, "bin/lib/tpl/Dockerfile.afk.tpl", "\n");
    const afterTpl = probe(root).stdout.split("\n");
    assert.notEqual(afterTpl[1], before[1], "an AFK template edit re-stamps the AFK image");
    assert.equal(afterTpl[0], before[0], "the interactive image stamp is untouched by an AFK-only template edit");
    appendTo(root, "bin/lib/tpl/ghfetch.sh.tpl", "x");
    const afterPayload = probe(root).stdout.split("\n");
    assert.notEqual(afterPayload[0], afterTpl[0], "a shared payload edit re-stamps the interactive image");
    assert.notEqual(afterPayload[1], afterTpl[1], "a shared payload edit re-stamps the AFK image");
    assert.equal(afterPayload[1], independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tree without the template sources yields an empty stamp the launch gate refuses, never a source-time abort", () => {
  const root = sandboxRoot();
  try {
    rmSync(join(root, "bin", "lib", "tpl"), { recursive: true, force: true });
    const r = probe(root);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), ["", ""]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function appendTo(root, rel, text) {
  const p = join(root, rel);
  writeFileSync(p, readFileSync(p, "utf8") + text);
}

function shipInto(consumer) {
  return spawnSync(
    "bash",
    ["-c", `set -euo pipefail\ndie() { echo "$*" >&2; exit 1; }\ninfo() { :; }\nsource ${JSON.stringify(join(ROOT, "bin", "lib", "shipmanifest.sh"))}\ncd ${JSON.stringify(consumer)}\nshipmanifest_ship ${JSON.stringify(join(ROOT, "bin"))}`],
    { encoding: "utf8" },
  );
}

test("shipping into a consumer writes the derived stamps beside the shipped launcher, and a launch there needs no template", () => {
  const consumer = mkdtempSync(join(tmpdir(), "pimirror-consumer-"));
  try {
    const r = shipInto(consumer);
    assert.equal(r.status, 0, r.stderr);
    const values = readFileSync(join(consumer, "bin", "lib", "pimirrorlib", "stampvalues.sh"), "utf8");
    assert.match(values, /^PIMIRROR_TPL_SHA_DOCKERFILE="[0-9a-f]{64}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="[0-9a-f]{64}"\n$/);
    const p = probe(consumer);
    assert.equal(p.status, 0, p.stderr);
    assert.deepEqual(p.stdout.split("\n").slice(0, 2), [
      independentSha(ROOT, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE),
      independentSha(ROOT, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK),
    ]);
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
});

test("a stray stampvalues.sh in a full source tree never shadows the live derivation", () => {
  const root = sandboxRoot();
  try {
    writeFileSync(join(root, "bin", "lib", "pimirrorlib", "stampvalues.sh"), `PIMIRROR_TPL_SHA_DOCKERFILE="${"a".repeat(64)}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="${"b".repeat(64)}"\n`);
    const r = probe(root);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), [
      independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE),
      independentSha(root, INPUTS.PIMIRROR_TPL_SHA_DOCKERFILE_AFK),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a partial template tree falls through to the shipped values instead of hashing a subset", () => {
  const root = sandboxRoot();
  try {
    rmSync(join(root, "bin", "lib", "tpl", "gitcred.sh.tpl"));
    const r = probe(root);
    assert.deepEqual(r.stdout.split("\n").slice(0, 2), ["", ""]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
