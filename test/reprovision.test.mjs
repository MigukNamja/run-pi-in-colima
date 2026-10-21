// Seam: the re-provisioning report (issue #93). A second installer run
// tells the user what happened to the provider set. The baseline is the
// models.json the previous run left on disk, read just before it is
// rewritten; a repo that never had one reports a first copy-all run rather
// than inventing a previous count; a hand-copied file is a valid baseline.
// The report always prints and collapses when nothing changed; a delta or a
// content change states the consequence: a changed models.json invalidates
// the image, and skipping the build leaves the rebuild to the launchers.
//
// Missing keys are reported (env gate, #91) and the env file is never
// written to; a key left behind by a removed provider is reported and left.
// A re-run whose model would silently rebind through a removed provider
// stops before provisioning, naming the copied providers and ids.
//
// All of the classification lives in bin/lib/providerkeys.sh (the parse
// owner) as pure functions — exercised here over fixtures, offline: no
// docker, no installer execution, no network. The installer wiring is
// pinned structurally (the suite's standing pattern for installer-side
// glue that cannot run offline: npm install needs a registry).
//
// #96: the report carries ONE verdict — PK_REPORT_WRITE (must the file be
// written) — and it is executed here over real files in a temp dir, exactly
// as the installer applies it: only `unchanged` may discard the generated
// copy; a first copy-all run must leave its models.json behind. ADR-0007:
// the BUILD verdict (PK_REPORT_CHANGED / MODELS_BUILD_INVALIDATED) is gone —
// the staged config is mounted at container start, never an image input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OWNER = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const PHASE = resolve(ROOT, "bin", "lib", "modelsfile.sh");
const AFKSLICE = resolve(ROOT, "bin", "lib", "afkslice.sh");
const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");

// Run a bash snippet with the module sourced; stdout is returned so each
// test prints exactly what it needs. Extra args become $1, $2, … for the
// snippet.
function runModule(script, ...args) {
  const r = spawnSync("bash", ["-c", `set -euo pipefail\nsource "$LIB"\n${script}`, "reprovision", ...args], {
    encoding: "utf8",
    env: { ...process.env, LIB: OWNER },
  });
  assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
  return { out: r.stdout, stderr: r.stderr };
}

const fixture = (dir, name, content) => {
  writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return join(dir, name);
};

const OLD_SET = {
  providers: {
    greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    gone: { baseUrl: "https://b.invalid", apiKey: "${GONE_API_KEY}", models: [] },
  },
};
const SAME_SET = JSON.parse(JSON.stringify(OLD_SET));
const NEW_SET = {
  providers: {
    greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    fresh: { baseUrl: "https://c.invalid", apiKey: "${FRESH_API_KEY}", models: [] },
  },
};

// --- pk_provider_names -------------------------------------------------------

test("pk_provider_names lists providers in file order, one per line", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const f = fixture(dir, "models.json", OLD_SET);
    const { out } = runModule(`pk_provider_names "$1"`, f);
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

// --- pk_required_names: the baseline reader must not clobber the host parse ---

test("pk_required_names reads a baseline WITHOUT clobbering the caller's parse buckets", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const host = fixture(dir, "host.json", NEW_SET);
    const base = fixture(dir, "base.json", OLD_SET);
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
    const hand = fixture(dir, "hand.json", `{\n  "providers": {\n    "myown": { "apiKey": "\${MYOWN_API_KEY}" }\n  }\n}\n`);
    const { out } = runModule(`printf "names=%s\\n" "$(pk_required_names "$1")"\nprintf "missing=%s\\n" "$(pk_required_names "$2")"\n`, hand, join(dir, "nope.json"));
    assert.match(out, /names=MYOWN_API_KEY/);
    assert.match(out, /missing=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- pk_prev_model_ref -------------------------------------------------------

test("pk_prev_model_ref reads the baked reference; absent or pre-#92 files yield nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const tui = fixture(dir, "tui.mts", 'const MODEL_REF = "greenpt/glm-5.3-flash";\nconst THINKING = "medium";\n');
    const pre92 = fixture(dir, "old.mts", 'const MODEL = "glm-5.3-flash";\n');
    const { out } = runModule(
      `printf "ref=%s\\n" "$(pk_prev_model_ref "$1")"\n` +
      `printf "pre92=%s\\n" "$(pk_prev_model_ref "$2")"\n` +
      `printf "nofile=%s\\n" "$(pk_prev_model_ref "$3")"\n`,
      tui, pre92, join(dir, "nope.mts"),
    );
    assert.match(out, /ref=greenpt\/glm-5\.3-flash/);
    assert.match(out, /pre92=$/m);
    assert.match(out, /nofile=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- pk_stale_env: keys left behind by a removed provider ---------------------

test("pk_stale_env flags a removed provider's key present in .env — and never writes the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const base = fixture(dir, "base.json", OLD_SET);
    const envf = fixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\nGONE_API_KEY=sk_live_y\nGH_TOKEN=gh_tok\nISSUE_TRACKER_TOKEN=zzz\n");
    const before = readFileSync(envf);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'pk_stale_env "$1" "GREENPT_API_KEY" "$2"\n' +
        'printf "stale=%s\\n" "$(printf "%s" "$PK_STALE_KEYS" | tr "\\n" ",")"\n',
        "x", envf, base,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stale=GONE_API_KEY,$/m);
    assert.ok(readFileSync(envf).equals(before), ".env must be byte-identical — reported and left, never written to");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pk_stale_env: still-required keys are not stale; a missing key is the gate's business; unreadable inputs stay quiet", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const base = fixture(dir, "base.json", OLD_SET);
    const envf = fixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\n");
    const missingBase = join(dir, "missing-base.json");
    const missingEnv = join(dir, "missing.env");
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'pk_stale_env "$1" "GREENPT_API_KEY" "$2"; printf "kept=%s\\n" "$PK_STALE_KEYS"\n' +
        'pk_stale_env "$1" "GREENPT_API_KEY" "$3"; printf "nobaseline=%s\\n" "$PK_STALE_KEYS"\n' +
        'pk_stale_env "$4" "GREENPT_API_KEY" "$2"; printf "noenv=%s\\n" "$PK_STALE_KEYS"\n',
        "x", envf, base, missingBase, missingEnv,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kept=$/m, "a still-required key is not stale (the gate reports it if missing)");
    assert.match(r.stdout, /nobaseline=$/m, "a missing baseline reports nothing — no previous count is invented");
    assert.match(r.stdout, /noenv=$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- pk_report: the four shapes ----------------------------------------------

function runReport(oldContent, newContent) {
  const dir = mkdtempSync(join(tmpdir(), "reprov-report-"));
  try {
    const oldF = oldContent === null ? null : fixture(dir, "old.json", oldContent);
    const newF = fixture(dir, "new.json", newContent);
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'if pk_report "$1" "$2"; then st=ok; else st=$?; fi\n' +
        'printf "st=%s\\nkind=%s\\nchanged=%s\\nwrite=%s\\n" "$st" "$PK_REPORT_KIND" "$PK_REPORT_CHANGED" "$PK_REPORT_WRITE"\n' +
        'while IFS= read -r line; do printf "line=%s\\n" "$line"; done <<< "$PK_REPORT_TEXT"\n',
        "x", oldF, newF,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("pk_report: no baseline on disk reports a first copy-all run, not a previous count", () => {
  const out = runReport(null, OLD_SET);
  assert.match(out, /st=ok/);
  assert.match(out, /kind=first/);
  assert.match(out, /changed=0/, "a first run invalidates no existing image");
  assert.match(out, /write=1/, "the write verdict is the kind's, not the build flag's (#96)");
  assert.match(out, /line=models\.json: first copy-all run — greenpt gone copied verbatim from the host set \(no baseline on disk\)/);
});

test("pk_report: an unchanged run collapses to one line", () => {
  const out = runReport(SAME_SET, OLD_SET);
  assert.match(out, /kind=unchanged/);
  assert.match(out, /changed=0/);
  assert.match(out, /write=0/, "unchanged is the only kind that discards the pending copy");
  assert.equal((out.match(/^line=/gm) || []).length, 1, "collapsed = exactly one report line");
  assert.match(out, /line=models\.json: unchanged — provider set still greenpt gone \(collapsed; nothing to do\)/);
});

test("pk_report: a provider delta reports added/removed plus the rebuild consequence", () => {
  const out = runReport(OLD_SET, NEW_SET);
  assert.match(out, /kind=set_changed/);
  assert.match(out, /changed=1/);
  assert.match(out, /write=1/);
  assert.match(out, /line=models\.json: provider set changed — added: fresh; removed: gone \(now: greenpt fresh\)/);
  assert.match(out, /line=a changed models\.json takes effect on the next container launch — no image rebuild needed \(config is mounted \+ copied at start, ADR-0007\)/);
});

test("pk_report: removal-only deltas say added: none; content-only changes keep the set line", () => {
  const removalOnly = {
    providers: { greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] } },
  };
  let out = runReport(OLD_SET, removalOnly);
  assert.match(out, /kind=set_changed/);
  assert.match(out, /added: none; removed: gone/);
  out = runReport(
    OLD_SET,
    (() => {
      const c = JSON.parse(JSON.stringify(OLD_SET));
      c.providers.greenpt.models.push({ id: "kimi-k3" });
      return c;
    })(),
  );
  assert.match(out, /kind=content_changed/);
  assert.match(out, /changed=1/);
  assert.match(out, /write=1/);
  assert.match(out, /line=models\.json: provider set unchanged \(greenpt gone\) but content changed — takes effect on the next container launch; no image rebuild needed \(config is mounted \+ copied at start, ADR-0007\)/);
});

test("the write verdict applied end to end: only `unchanged` discards the generated models.json (#96)", () => {
  // Executes the seam the installer drives — pk_report's verdict followed by
  // exactly the installer's mechanical consequence (mv on PK_REPORT_WRITE,
  // rm otherwise) — over real files in a temp dir. The no-baseline row is
  // the #96 regression: the write decision used to ride the build-invalidation
  // flag, so a first copy-all run deleted its own generated models.json and
  // the image build then failed on the missing COPY input.
  const render = (c) => (typeof c === "string" ? c : JSON.stringify(c, null, 2) + "\n");
  const applyVerdict = (oldContent, newContent, check) => {
    const dir = mkdtempSync(join(tmpdir(), "reprov-apply-"));
    try {
      const baseline = join(dir, "models.json");
      const pending = join(dir, "models.json.new");
      if (oldContent !== null) writeFileSync(baseline, render(oldContent));
      writeFileSync(pending, render(newContent));
      const r = spawnSync(
        "bash",
        [
          "-c",
          'set -euo pipefail\n' +
          'source "$LIB"\n' +
          'pk_report "$1" "$2"\n' +
          'printf "kind=%s\\nchanged=%s\\nwrite=%s\\n" "$PK_REPORT_KIND" "$PK_REPORT_CHANGED" "$PK_REPORT_WRITE"\n' +
          'while IFS= read -r line; do printf "line=%s\\n" "$line"; done <<< "$PK_REPORT_TEXT"\n' +
          'if [[ "$PK_REPORT_WRITE" == "1" ]]; then mv "$2" "$1"; else rm -f "$2"; fi\n' +
          '[[ -f "$1" ]] && echo "baseline=present" || echo "baseline=absent"\n' +
          '[[ -f "$2" ]] && echo "pending=present" || echo "pending=gone"\n',
          "x", baseline, pending,
        ],
        { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
      );
      assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
      check(r.stdout, baseline);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // No baseline on disk (deleted by hand, a pre-rename checkout, partial
  // provisioning): the generated file must SURVIVE, and the report must
  // still say a first copy-all run.
  applyVerdict(null, OLD_SET, (out, baseline) => {
    assert.match(out, /kind=first/);
    assert.match(out, /changed=0/, "a first run invalidates no existing image");
    assert.match(out, /write=1/);
    assert.match(out, /first copy-all run/);
    assert.match(out, /baseline=present/, "the generated models.json must be left behind — the image build COPYs it");
    assert.match(out, /pending=gone/);
    assert.equal(readFileSync(baseline, "utf8"), render(OLD_SET), "the baseline is the generated copy, byte-identical");
  });
  // unchanged: the ONLY kind that discards the pending copy.
  applyVerdict(SAME_SET, SAME_SET, (out) => {
    assert.match(out, /kind=unchanged/);
    assert.match(out, /changed=0/);
    assert.match(out, /write=0/);
    assert.match(out, /baseline=present/);
    assert.match(out, /pending=gone/, "byte-identical — the pending copy carries nothing new");
  });
  // content_changed: same provider set, different bytes → replaced.
  applyVerdict(
    OLD_SET,
    (() => {
      const c = JSON.parse(JSON.stringify(OLD_SET));
      c.providers.greenpt.models.push({ id: "kimi-k3" });
      return c;
    })(),
    (out) => {
      assert.match(out, /kind=content_changed/);
      assert.match(out, /changed=1/);
      assert.match(out, /write=1/);
    },
  );
  // set_changed: provider delta → replaced.
  applyVerdict(OLD_SET, NEW_SET, (out) => {
    assert.match(out, /kind=set_changed/);
    assert.match(out, /changed=1/);
    assert.match(out, /write=1/);
  });
});

test("pk_report: a missing NEW file is a caller bug — status 3", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const oldF = fixture(dir, "old.json", OLD_SET);
    const r = spawnSync(
      "bash",
      ["-c", 'set -euo pipefail\nsource "$LIB"\npk_report "$1" "$2" && echo ok || echo "rc=$?"\n', "x", oldF, join(dir, "nope.json")],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.match(r.stdout, /rc=3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- installer wiring (structural pins; the installer cannot run offline) -----

test("installer wiring: --model is marked explicit; the removed-provider guard stops before provisioning", () => {
  // #131: the guard moved into the key-gate phase module; the order pin
  // becomes: the phase call (which carries the guard) precedes provisioning.
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(src, /--model\)           need_value "\$@"; MODEL="\$2"; MODEL_EXPLICIT=1/, "--model must set MODEL_EXPLICIT=1");
  assert.match(phase, /PREV_MODEL_REF="\$\(pk_prev_model_ref "\$REPO\/.sandcastle\/tui\.mts"\)"/, "the previous binding is read from the baked tui.mts");
  assert.match(phase, /"\$MODEL_EXPLICIT" -eq 0/, "the guard fires only when --model was NOT passed (an explicit model is a deliberate re-choice)");
  assert.match(phase, /which the copied set no longer has \u2014 copied providers and ids:/, "the refusal names the copied providers and ids");
  assert.match(phase, /pass --model <provider\/id> to choose the provider explicitly/, "the remedy is spelled out");
  // Order: the guard must run BEFORE provisioning \u2014 the phase call (which
  // carries it) precedes the provisioning phases (#131).
  const gateAt = src.indexOf("phase_key_gate");
  const provAt = src.indexOf("phase_models_file");
  assert.ok(gateAt > -1 && provAt > gateAt, "the key gate must stop before provisioning");
});
test("installer wiring: stale keys are warned and left; the env file is never written to on that path", () => {
  // #131: the stale report moved into the key-gate phase module.
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /pk_stale_env "\$ENV_FILE" "\$PK_REQUIRED_LIST" "\$REPO\/.sandcastle\/models\.json"/);
  assert.match(phase, /is still in \$ENV_FILE but no copied provider declares it \(the previous models\.json required it\) \u2014 left as-is/);
  // The stale-report block must not redirect into the env file (write-once).
  const block = phase.slice(phase.indexOf("Stale provider keys (#93)"), phase.indexOf("# Canonical env template"));
  assert.ok(!/\$\{?ENV_FILE\}?\s*(>|>>)/.test(block), "the stale-report block must never write $ENV_FILE");
  // Order: the stale report precedes the env gate, so a run with both shows both.
  const staleAt = phase.indexOf("Stale provider keys (#93)");
  const gateAt = phase.indexOf('env_require_provider_keys "$ENV_FILE"');
  assert.ok(staleAt > -1 && gateAt > staleAt, "the stale report must precede the missing-key gate");
});
test("installer wiring: phase_models_file reports via pk_report and honors its verdict", () => {
  // #130: the models-file phase moved into bin/lib/modelsfile.sh — the
  // verdict wiring greps re-target onto the module interface.
  const src = readFileSync(PHASE, "utf8");
  assert.match(src, /pk_report "\$MODELS_FILE" "\$MODELS_FILE\.new"/, "the baseline is read just before it is rewritten");
  assert.match(
    src,
    /if \[\[ "\$PK_REPORT_WRITE" == "1" \]\]; then\n  mv "\$MODELS_FILE\.new" "\$MODELS_FILE"/,
    "the write decision keys off the report's write verdict — a first copy-all run must write (#96)",
  );
  assert.match(src, /done <<< "\$PK_REPORT_TEXT"/, "the report always prints");
  // ADR-0007: the BUILD verdict is gone — models.json is not an image input,
  // so there is no MODELS_BUILD_INVALIDATED flag and no --skip-build warning
  // keyed on it (a config change costs zero rebuilds).
  assert.ok(!src.includes("MODELS_BUILD_INVALIDATED"), "the build verdict must be gone (config is mounted, not baked — ADR-0007)");
  for (const gone of ["matches host config (unchanged)", "host config changed — image rebuild required", "generated from host config", "invalidates the image build"]) {
    assert.ok(!src.includes(gone), `the stale report line must be replaced: "${gone}"`);
  }
});

test("models.json is never an image input (ADR-0007): the build hashes cover the Dockerfile + entrypoint only", () => {
  // Regression pin for the ADR-0007 un-baking: neither build's hash inputs
  // may include the staged config; both must include the entrypoint script.
  // #127–#130 split the build sites into phase modules; #152 C4 moved the
  // interactive hash into bin/lib/interactivebuild.sh, the AFK hash lives
  // in bin/lib/afkslice.sh.
  const src = readFileSync(INSTALLER, "utf8");
  const afkPhase = readFileSync(AFKSLICE, "utf8");
  const ibuild = readFileSync(resolve(ROOT, "bin", "lib", "interactivebuild.sh"), "utf8");
  assert.match(afkPhase, /image_hash_compute "\$AFK_DF" \.sandcastle\/entrypoint\.sh/, "AFK hash: Dockerfile.afk + entrypoint.sh");
  assert.match(ibuild, /HASH_INPUTS=\("\$DF" \.sandcastle\/entrypoint\.sh\)/, "interactive hash: Dockerfile + entrypoint.sh");
  assert.ok(!/image_hash_compute [^\n]*models\.json/.test(src + afkPhase + ibuild), "no hash input may name models.json");
  // The launchers agree (same inputs, same formula).
  for (const tpl of ["bin/lib/tpl/afk.sh.tpl", "bin/lib/tpl/tui.sh.tpl"]) {
    const lsrc = readFileSync(resolve(import.meta.dirname, "..", tpl), "utf8");
    assert.ok(!/image_hash_compute[^\n]*models\.json/.test(lsrc) && !/H_INPUTS=\([^\n]*MODELS/.test(lsrc), `${tpl}: config must not be a launcher hash input`);
  }
});

test("MODELS_FILE survives the models-file phase: downstream reads still work after the function returns", () => {
  // #109: the scaffold's models.json path was declared local to
  // generate_models_file, but the AFK image-hash computation and the
  // interactive image-hash inputs read it after the function returns — under
  // the installer's set -euo pipefail every run aborted with an unbound
  // variable the moment the generate-models step returned (after the file
  // was written, before the interactive build and both smoke tests).
  // Executed, not grepped: source-grep coverage is why the fatal scope error
  // reached main. The REAL function body is extracted from the installer and
  // run in a scratch repo under set -u, then the variable is read the way
  // the installer reads it — after the function returns. A re-scoped local
  // fails this test with the same unbound-variable abort the installer
  // suffers (full installer execution stays out of reach offline: npm
  // registry, docker — the suite's standing constraint).
  const dir = mkdtempSync(join(tmpdir(), "reprov-scope-"));
  writeFileSync(join(dir, "models.json"), JSON.stringify({
    providers: {
      greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    },
  }));
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        [
          'set -euo pipefail',
          '[[ -d .sandcastle ]] || mkdir -p .sandcastle',
          'source "$BINLIB/providerkeys.sh"',
          'source "$BINLIB/secretgate.sh"',
          'info() { printf \'%s\\n\' "$*"; }',
          'warn() { printf \'WARN: %s\\n\' "$*"; }',
          'die() { printf \'DIE: %s\\n\' "$*"; exit 78; }',
          // The real installer flow: the host parse has already classified
          // the source set clean, so its violation bucket arrives empty.
          'PK_REFUSAL_TEXT=""',
          'sed -n "/^phase_models_file() {/,/^}$/p" "$1" > .fn.sh',
          '[[ -s .fn.sh ]] || { echo "harness: function extraction failed" >&2; exit 64; }',
          'source .fn.sh',
          'MODELS_SRC="$2"',
          'phase_models_file',
          // The downstream reads (AFK image-hash, interactive HASH_INPUTS)
          // run AFTER this point — under the installer\'s set -u an unset
          // MODELS_FILE aborts exactly here.
          'if [[ -n "${MODELS_FILE+x}" ]]; then',
          '  printf \'AFTER=%s\\n\' "$MODELS_FILE"',
          'else',
          '  echo "SCOPE-FAIL: MODELS_FILE is not set after phase_models_file returned"',
          '  exit 70',
          'fi',
        ].join("\n"),
        "reprov-scope",
        PHASE,
        join(dir, "models.json"),
      ],
      {
        encoding: "utf8",
        cwd: dir,
        env: { ...process.env, BINLIB: resolve(ROOT, "bin", "lib") },
      },
    );
    assert.equal(
      r.status, 0,
      `the installer\'s scope contract is broken (stderr: ${r.stderr.trim()}); stdout: ${r.stdout.trim()}`,
    );
    assert.match(r.stdout, /^AFTER=\.sandcastle\/models\.json$/m, "the models.json path must survive the function return with its installer value");
    assert.ok(existsSync(join(dir, ".sandcastle", "models.json")), "a first copy-all run must leave the generated models.json behind (the image build\'s COPY input)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Text-level tripwire on the same contract: no local list may carry the
  // path again (cheap belt-and-braces beside the executed proof above).
  const src = readFileSync(INSTALLER, "utf8") + "\n" + readFileSync(PHASE, "utf8");
  assert.ok(!/local [^\n]*MODELS_FILE/.test(src), "MODELS_FILE must stay global (the installer reads it after phase_models_file returns, #130)");
});
