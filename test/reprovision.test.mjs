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
const AFK_RENDERBUILD = resolve(ROOT, "bin", "lib", "slice", "afkslicelib", "renderbuild.sh");
const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");

function runModule(script, args = []) {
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


test("pk_provider_names lists providers in file order, one per line", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-"));
  try {
    const f = fixture(dir, "models.json", OLD_SET);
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
    const tui = fixture(dir, "tui.mts", 'const MODEL_REF = "greenpt/glm-5.3-flash";\nconst THINKING = "medium";\n');
    const pre92 = fixture(dir, "old.mts", 'const MODEL = "glm-5.3-flash";\n');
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
    const base = fixture(dir, "base.json", OLD_SET);
    const envf = fixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\nGONE_API_KEY=sk_live_y\nGH_TOKEN=gh_tok\nISSUE_TRACKER_TOKEN=zzz\n");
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
    const base = fixture(dir, "base.json", OLD_SET);
    const envf = fixture(dir, ".env", "GREENPT_API_KEY=sk_live_x\n");
    const storef = fixture(dir, "provider-keys.env", "GREENPT_API_KEY=skv\nOLD_API_KEY=skv-old\n# a comment line is not a name\n\nnot a name either\n");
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
  assert.match(out, /line=a changed models\.json takes effect on the next container launch — no image rebuild needed \(config is mounted \+ copied at start\)/);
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
  assert.match(out, /line=models\.json: provider set unchanged \(greenpt gone\) but content changed — takes effect on the next container launch; no image rebuild needed \(config is mounted \+ copied at start\)/);
});

test("the write verdict applied end to end: only `unchanged` discards the generated models.json (#96)", () => {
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
  applyVerdict(null, OLD_SET, (out, baseline) => {
    assert.match(out, /kind=first/);
    assert.match(out, /changed=0/, "a first run invalidates no existing image");
    assert.match(out, /write=1/);
    assert.match(out, /first copy-all run/);
    assert.match(out, /baseline=present/, "the generated models.json must be left behind — the image build COPYs it");
    assert.match(out, /pending=gone/);
    assert.equal(readFileSync(baseline, "utf8"), render(OLD_SET), "the baseline is the generated copy, byte-identical");
  });
  applyVerdict(SAME_SET, SAME_SET, (out) => {
    assert.match(out, /kind=unchanged/);
    assert.match(out, /changed=0/);
    assert.match(out, /write=0/);
    assert.match(out, /baseline=present/);
    assert.match(out, /pending=gone/, "byte-identical — the pending copy carries nothing new");
  });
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


test("installer wiring: --model is marked explicit; the removed-provider guard stops before provisioning", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(src, /--model\)           need_value "\$@"; MODEL="\$2"; MODEL_EXPLICIT=1/, "--model must set MODEL_EXPLICIT=1");
  assert.match(phase, /PREV_MODEL_REF="\$\(pk_prev_model_ref "\$REPO\/.sandcastle\/tui\.mts"\)"/, "the previous binding is read from the baked tui.mts");
  assert.match(phase, /"\$MODEL_EXPLICIT" -eq 0/, "the guard fires only when --model was NOT passed (an explicit model is a deliberate re-choice)");
  assert.match(phase, /which the copied set no longer has \u2014 copied providers and ids:/, "the refusal names the copied providers and ids");
  assert.match(phase, /pass --model <provider\/id> to choose the provider explicitly/, "the remedy is spelled out");
  const gateAt = src.indexOf("phase_key_gate");
  const provAt = src.indexOf("phase_models_file");
  assert.ok(gateAt > -1 && provAt > gateAt, "the key gate must stop before provisioning");
});
test("installer wiring: the models-file phase precedes the AFK-slice phase in the provisioning order", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const modelsAt = src.indexOf("phase_models_file");
  const afkAt = src.indexOf("phase_afk_slice");
  assert.ok(modelsAt > -1 && afkAt > modelsAt, "slice ④ (models file) must run before slice ① (AFK slice)");
});
test("installer wiring: stale keys are warned and left; the env file is never written to on that path", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /pk_stale_env "\$ENV_FILE" "\$PK_REQUIRED_LIST" "\$REPO\/.sandcastle\/models\.json"/);
  assert.match(phase, /is still in \$ENV_FILE but no copied provider declares it \(the previous models\.json required it\) \u2014 left as-is/);
  assert.match(phase, /pk_stale_store_report "\$\(env_proxy_store_dir\)\/provider-keys\.env" "\$PK_REQUIRED_LIST" warn/, "#683: the store-side report resolves the store through env_proxy_store_dir — never a hardcoded home path");
  const block = phase.slice(phase.indexOf("pk_stale_env"), phase.indexOf("if env_proxy_store_live"));
  assert.ok(!/\$\{?ENV_FILE\}?\s*(>|>>)/.test(block), "the stale-report block must never write $ENV_FILE");
  const staleAt = phase.indexOf("pk_stale_env");
  const storeAt = phase.indexOf("pk_stale_store_report");
  const gateAt = phase.indexOf("kg_proxy_gate_checks", phase.indexOf("if env_proxy_store_live"));
  assert.ok(staleAt > -1 && gateAt > staleAt, "the stale report must precede the store gate (#357: the store's provider-keys.env, not .env, is the key source)");
  assert.ok(storeAt > staleAt && gateAt > storeAt, "#683: the store-side report sits after the .env report, still before the store gate");
});
test("installer wiring: phase_models_file reports via pk_report and honors its verdict", () => {
  const src = readFileSync(PHASE, "utf8");
  assert.match(src, /pk_report "\$MODELS_FILE" "\$MODELS_FILE\.new"/, "the baseline is read just before it is rewritten");
  assert.match(
    src,
    /if \[\[ "\$PK_REPORT_WRITE" == "1" \]\]; then\n  mv "\$MODELS_FILE\.new" "\$MODELS_FILE"/,
    "the write decision keys off the report's write verdict — a first copy-all run must write (#96)",
  );
  assert.match(src, /done <<< "\$PK_REPORT_TEXT"/, "the report always prints");
  assert.ok(!src.includes("MODELS_BUILD_INVALIDATED"), "the build verdict must be gone (config is mounted, not baked)");
  for (const gone of ["matches host config (unchanged)", "host config changed — image rebuild required", "generated from host config", "invalidates the image build"]) {
    assert.ok(!src.includes(gone), `the stale report line must be replaced: "${gone}"`);
  }
});

test("models.json is never an image input: the build hashes cover the Dockerfile + entrypoint only", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const afkPhase = readFileSync(AFK_RENDERBUILD, "utf8");
  const ibuild = readFileSync(resolve(ROOT, "bin", "lib", "image", "interactivebuild.sh"), "utf8");
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8");
  assert.match(afkPhase, /image_hash_compute "\$AFK_DF" \.sandcastle\/entrypoint\.sh/, "AFK hash: Dockerfile.afk + entrypoint.sh");
  assert.match(lib, /image_hash_compute "\$df" \$\{epi:\+"\$epi"\}/, "the delegated hash covers the caller's dockerfile + entrypoint (image_ensure, empty epi skipped)");
  assert.ok(!/image_hash_compute [^\n]*models\.json/.test(src + afkPhase + ibuild + lib), "no hash input may name models.json");
  for (const tpl of ["bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"]) {
    const lsrc = readFileSync(resolve(import.meta.dirname, "..", tpl), "utf8");
    assert.ok(!/image_hash_compute[^\n]*models\.json/.test(lsrc) && !/H_INPUTS=\([^\n]*MODELS/.test(lsrc), `${tpl}: config must not be a launcher hash input`);
  }
});

test("MODELS_FILE survives the models-file phase: downstream reads still work after the function returns", () => {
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
          'PK_REFUSAL_TEXT=""',
          'sed -n "/^phase_models_file() {/,/^}$/p" "$1" > .fn.sh',
          '[[ -s .fn.sh ]] || { echo "harness: function extraction failed" >&2; exit 64; }',
          'source .fn.sh',
          'MODELS_SRC="$2"',
          'phase_models_file',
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
        env: { ...process.env, BINLIB: resolve(ROOT, "bin", "lib"), RPI_PROXY_STORE_DIR: join(dir, "no-store") },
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
  const src = readFileSync(INSTALLER, "utf8") + "\n" + readFileSync(PHASE, "utf8");
  assert.ok(!/local [^\n]*MODELS_FILE/.test(src), "MODELS_FILE must stay global (the installer reads it after phase_models_file returns, #130)");
});
