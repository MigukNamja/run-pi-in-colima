import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFixture, OWNER, OLD_SET, NEW_SET } from "./reprovision-fixture.mjs";

function runModule(script, args = []) {
  const r = spawnSync("bash", ["-c", `set -euo pipefail\nsource "$LIB"\n${script}`, "reprovision", ...args], {
    encoding: "utf8",
    env: { ...process.env, LIB: OWNER },
  });
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return { out: r.stdout, stderr: r.stderr };
}

test("pk_provider_names lists providers in file order, one per line", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const f = writeFixture(dir, "models.json", OLD_SET);
    const { out } = runModule(`pk_provider_names "$1"`, [f]);
    assert.equal(out, "greenpt\ngone\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pk_provider_names: unreadable file is a status-3 with a stderr note", () => {
  const r = spawnSync(
    "bash",
    ["-c", 'set -euo pipefail\nsource "$LIB"\npk_provider_names "$1" && echo ok || echo "rc=$?"\n', "x", join(tmpdir(), "reprov-nope.json")],
    { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
  );
  assert.match(r.stdout, /rc=3/);
  assert.match(r.stderr, /pk_provider_names/);
});


test("pk_required_names reads a baseline WITHOUT clobbering the caller's parse buckets", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const host = writeFixture(dir, "host.json", NEW_SET);
    const base = writeFixture(dir, "base.json", OLD_SET);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'pk_parse "$1"\n' +
        'before_list="$PK_REQUIRED_LIST"\n' +
        'names="$(pk_required_names "$2")"\n' +
        'after_req="$(printf "%s" "$PK_REQUIRED" | tr "\\n" ",")"\n' +
        'printf "host_list=%s\\nbase_names=%s\\nafter_list=%s\\nafter_req=%s\\nrefusal=%s\\nnotes=%s\\n" \\\n' +
        '  "$before_list" "$names" "$PK_REQUIRED_LIST" "$after_req" "${PK_REFUSAL_TEXT-}" "${PK_NOTES-}"\n',
        "x", host, base,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, r.stderr);
    const out = Object.fromEntries(r.stdout.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    assert.equal(out.host_list, "GREENPT_API_KEY FRESH_API_KEY");
    assert.equal(out.base_names, "GREENPT_API_KEY GONE_API_KEY");
    assert.equal(out.after_list, out.host_list, "the baseline parse must not clobber PK_REQUIRED_LIST");
    assert.equal(out.after_req, "GREENPT_API_KEY,FRESH_API_KEY,", "the baseline parse must not clobber PK_REQUIRED");
    assert.equal(out.refusal, "", "the baseline parse must not leak rendered violations into the host buckets (#125)");
    assert.equal(out.notes, "", "the baseline parse must not leak soft notes into the host buckets (#125)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pk_required_names: a hand-copied baseline is a valid baseline; an unreadable one yields empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const hand = writeFixture(dir, "hand.json", `{\n  "providers": {\n    "myown": { "apiKey": "\${MYOWN_API_KEY}" }\n  }\n}\n`);
    const { out } = runModule(`printf "names=%s\\n" "$(pk_required_names "$1")"\nprintf "missing=%s\\n" "$(pk_required_names "$2")"\n`, [hand, join(dir, "nope.json")]);
    assert.match(out, /names=MYOWN_API_KEY/);
    assert.match(out, /missing=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("pk_prev_model_ref reads the baked reference; absent or pre-#92 files yield nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const tui = writeFixture(dir, "tui.mts", 'const MODEL_REF = "greenpt/glm-5.3-flash";\nconst THINKING = "medium";\n');
    const pre92 = writeFixture(dir, "old.mts", 'const MODEL = "glm-5.3-flash";\n');
    const { out } = runModule(
      `printf "ref=%s\\n" "$(pk_prev_model_ref "$1")"\n` +
      `printf "pre92=%s\\n" "$(pk_prev_model_ref "$2")"\n` +
      `printf "nofile=%s\\n" "$(pk_prev_model_ref "$3")"\n`,
      [tui, pre92, join(dir, "nope.mts")],
    );
    assert.match(out, /ref=greenpt\/glm-5\.3-flash/);
    assert.match(out, /pre92=$/m);
    assert.match(out, /nofile=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("pk_stale_env flags a removed provider's key present in .env — and never writes the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const base = writeFixture(dir, "base.json", OLD_SET);
    const envf = writeFixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\nGONE_API_KEY=sk_live_y\nGH_TOKEN=gh_tok\nISSUE_TRACKER_TOKEN=zzz\n");
    const before = readFileSync(envf);
    const { out } = runModule(
      'pk_stale_env "$1" "GREENPT_API_KEY" "$2"\n' +
      'printf "stale=%s\\n" "$(printf "%s" "$PK_STALE_KEYS" | tr "\\n" ",")"\n',
      [envf, base],
    );
    assert.match(out, /stale=GONE_API_KEY,$/m);
    assert.ok(readFileSync(envf).equals(before), ".env must be byte-identical — reported and left, never written to");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pk_stale_env / pk_stale_store_report: still-required keys are not stale; unreadable and missing inputs stay quiet; the store is left byte-identical", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const base = writeFixture(dir, "base.json", OLD_SET);
    const envf = writeFixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\n");
    const storef = writeFixture(dir, "provider-keys.env", "GREENPT_API_KEY=skv\nOLD_API_KEY=skv-old\n# a comment line is not a name\n\nnot a name either\n");
    const missing = join(dir, "missing");
    const beforeStore = readFileSync(storef);
    const { out } = runModule(
      'pk_stale_env "$1" "GREENPT_API_KEY" "$2"; printf "kept=%s\\n" "$PK_STALE_KEYS"\n' +
      'pk_stale_env "$1" "GREENPT_API_KEY" "$3"; printf "nobaseline=%s\\n" "$PK_STALE_KEYS"\n' +
      'pk_stale_env "$3" "GREENPT_API_KEY" "$2"; printf "noenv=%s\\n" "$PK_STALE_KEYS"\n' +
      'stub() { printf "E:%s\\n" "$*"; }\n' +
      'pk_stale_store_report "$4" "GREENPT_API_KEY" stub\n' +
      'pk_stale_store_report "$3" "GREENPT_API_KEY" stub; printf "missing=%s\\n" "quiet"\n',
      [envf, base, missing, storef],
    );
    assert.match(out, /kept=$/m, "a still-required key is not stale (the gate reports it if missing)");
    assert.match(out, /nobaseline=$/m, "a missing baseline reports nothing — no previous count is invented");
    assert.match(out, /noenv=$/m);
    assert.match(out, /E:OLD_API_KEY is in .*provider-keys\.env but no copied provider declares it — left as-is; remove the line if the provider is gone for good\.$/m, "a live key no copied provider declares is named (#683)");
    assert.ok(!out.includes("GREENPT_API_KEY is in"), "a declared key is never reported");
    assert.equal((out.match(/^E:/gm) ?? []).length, 1, "a missing store file stays silent");
    assert.ok(readFileSync(storef).equals(beforeStore), "the store is byte-identical — reported and left, never written to");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
