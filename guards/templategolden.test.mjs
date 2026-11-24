import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "render.sh");
const SENTENCES = resolve(import.meta.dirname, "..", "bin", "lib", "sentences.sh");
const TPL_DIR = resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl");
const FIXTURES = resolve(import.meta.dirname, "..", "harness", "fixtures", "templates");
const LIVE = resolve(import.meta.dirname, "..", ".sandcastle");
const HERDR_SRC = resolve(import.meta.dirname, "..", "herdr", "src");
const TUI_RUN_SRC = resolve(import.meta.dirname, "..", "tui-run", "src");

const BROKER_MODULES = [
  "herdr-broker/herdr-broker.mjs",
  "herdr-broker/herdr-broker-auth.mjs",
  "herdr-broker/herdr-broker-connection.mjs",
  "herdr-broker/herdr-broker-context.mjs",
  "herdr-broker/herdr-broker-inspect.mjs",
  "herdr-broker/herdr-broker-listen.mjs",
  "herdr-broker/herdr-broker-pause.mjs",
  "herdr-broker/herdr-broker-report.mjs",
  "herdr-broker/herdr-broker-request.mjs",
  "herdr-broker/herdr-broker-resume.mjs",
  "herdr-broker/herdr-broker-session-meta.mjs",
  "herdr-broker/herdr-broker-upstream.mjs",
  "herdr-broker/herdr-broker-watchdog.mjs",
  "herdr-broker/herdr-broker-wire.mjs",
];

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";
const NPM_EXTENSIONS = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];
const NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}"`).join(" ") + " ";

const PINNED_CLI = "@earendil-works/pi-coding-agent@9.9.9";
const PINNED_NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}@9.9.9"`).join(" ") + " ";

function pimirrorStamp(tplName) {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "image", "pimirror.sh"))}`,
      `printf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror stamp probe failed: ${r.stderr}`);
  const [shaDf, shaAf] = r.stdout.split("\n");
  const sha = { "Dockerfile.tpl": shaDf, "Dockerfile.afk.tpl": shaAf }[tplName];
  assert.ok(sha, `no stamp constant for ${tplName}`);
  return `# render stamp: tpl ${tplName} sha256:${sha} — template changed? run bin/init-repo.sh\n`;
}

const LIVE_CLI = /^RUN npm install -g (\S+)$/;
const LIVE_EXTENSIONS = /^RUN cd \S+ && for p in (.*?) ; do pi install /;
const LIVE_PROVIDER_KEYS = /^ *'  unset (.+)' \\$/;

function recoverLiveValue(live, label, shape) {
  const hits = [...readFileSync(live, "utf8").matchAll(new RegExp(shape, "gm"))];
  assert.equal(
    hits.length,
    1,
    `${live}: expected exactly one ${label} line matching ${shape.source}, found ${hits.length} — the provisioned shape changed, so teach this recovery the new line rather than trusting a stale artifact`,
  );
  return hits[0][1];
}

function bakedValues() {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(RENDER)}`,
      `printf '%s\\0' "GITLEAKS_RUN=$(cat ${JSON.stringify(join(TPL_DIR, "gitleaks.tpl"))})"`,
      `printf '%s\\0' "RW_VERSION=$(source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "repowisepin.sh"))} && repowise_pin)"`,
      `printf '%s\\0' "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "ghfetch.sh.tpl"))})"`,
      `printf '%s\\0' "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "gitcred.sh.tpl"))})"`,
      `printf '%s\\0' "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "tstrial.sh.tpl"))})"`,
      `printf '%s\\0' "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "hold.sh.tpl"))})"`,
      `printf '%s\\0' "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "piwork.sh.tpl"))})"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `baked-script render-value probe failed: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}

function bakeValues() {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "image", "imagebuild.sh"))}`,
      `printf '%s\\0' "FRONTEND_BAKE=$(frontend_bake_stage)"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `front-end bake render-value probe failed: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}

function render(tpl, values = []) {
  const dir = mkdtempSync(join(tmpdir(), "golden-"));
  const dst = join(dir, "rendered");
  const r = spawnSync(
    "bash",
    [
      "-c",
      `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(SENTENCES)} && render_template ${JSON.stringify(dst)} ${JSON.stringify(tpl)} "$@" \"\${SENTENCE_ARGS[@]}\"`,
      "render_template",
      ...values,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `render of ${tpl} failed: ${r.stderr}`);
  return { bytes: readFileSync(dst), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const goldenBytes = (name) => readFileSync(join(FIXTURES, name.split("/").pop()));

test("afk.sh renders byte-identical to the heredoc generator's output (#357: no key-name render value)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "afk.sh.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("afk.sh.golden")), "afk.sh render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("tui.sh renders byte-identical to the heredoc generator's output (#357: no key-name render value)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "tui.sh.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("tui.sh.golden")), "tui.sh render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("herdr-working.mjs renders byte-identical to the heredoc generator's output (folder source)", () => {
  const { bytes, cleanup } = render(join(HERDR_SRC, "herdr/herdr-working.mjs"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-working.mjs.golden")), "herdr-working.mjs render drifted");
  } finally {
    cleanup();
  }
});

for (const name of ["herdr/herdr-ladder-wire.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-channel.mjs"]) {
  test(`${name} renders byte-identical to its frozen golden (#662, folder source)`, (t) => {
    const { bytes, cleanup } = render(join(HERDR_SRC, name));
    t.after(cleanup);
    assert.ok(bytes.equals(goldenBytes(`${name}.golden`)), `${name} render drifted`);
    assert.ok(bytes.equals(readFileSync(join(LIVE, name))), `${name} render diverged from the live provisioned copy`);
  });
}

for (const name of BROKER_MODULES) {
  test(`${name} renders byte-identical to its frozen golden (folder source)`, () => {
    const { bytes, cleanup } = render(join(HERDR_SRC, name));
    try {
      assert.ok(bytes.equals(goldenBytes(`${name}.golden`)), `${name} render drifted from the golden frozen at #409's split (the render is a verified copy: no substitution pairs)`);
    } finally {
      cleanup();
    }
  });
}

test("herdr-ladder.mjs renders byte-identical to the frozen golden (#67, folder source)", () => {
  const { bytes, cleanup } = render(join(HERDR_SRC, "herdr/herdr-ladder.mjs"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-ladder.mjs.golden")), "herdr-ladder.mjs render drifted");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "herdr/herdr-ladder.mjs"))), "herdr-ladder.mjs render diverged from the live provisioned copy");
  } finally {
    cleanup();
  }
});

test("SETUP_ISSUE_TRACKER.md renders byte-identical to the heredoc generator's output", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "SETUP_ISSUE_TRACKER.md.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("SETUP_ISSUE_TRACKER.md.golden")), "setup-doc render drifted");
  } finally {
    cleanup();
  }
});

function seamValues(kind) {
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "seamcontract.sh"))} && ${kind}`],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `seamcontract probe failed: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

test("tui.mts renders byte-identical to the heredoc generator's output (frozen values, folder source)", () => {
  const guardDeletes = [...PROVIDER_KEY_NAMES.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]
    .map((k) => `delete process.env.${k};`)
    .join("\n");
  const { bytes, cleanup } = render(join(TUI_RUN_SRC, "tui.mts.tpl"), [
    `MODEL_REF=${MODEL_REF}`,
    `THINKING=${THINKING}`,
    `IMAGE=${IMAGE}`,
    `GUARD_DELETES=${guardDeletes}`,
    ...seamValues("seam_tui_render_values"),
  ]);
  try {
    assert.ok(bytes.equals(goldenBytes("tui.mts.golden")), "tui.mts render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile.afk renders byte-identical to the frozen golden (#127, synthetic pin — determinism)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.afk.tpl"), [`PI_CLI_PKG=${PINNED_CLI}`, ...bakedValues(), ...seamValues("seam_dockerfile_render_values"), ...bakeValues()]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(goldenBytes("Dockerfile.afk.golden")), "Dockerfile.afk render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile.afk tracks the live provisioned copy with the pin recovered from it (freshness)", () => {
  const live = join(LIVE, "Dockerfile.afk");
  if (!existsSync(live)) return;
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.afk.tpl"), [
    `PI_CLI_PKG=${recoverLiveValue(live, "pi CLI install", LIVE_CLI)}`,
    ...bakedValues(),
    ...seamValues("seam_dockerfile_render_values"),
    ...bakeValues(),
  ]);
  try {
    assert.ok(
      Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile.afk diverged from the current template render at its own pins — re-run: ./bin/init-repo.sh . --skip-build",
    );
  } finally {
    cleanup();
  }
});

test("Dockerfile renders byte-identical to the frozen golden (synthetic pins — determinism)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.tpl"), [
    ...bakedValues(),
    `NPM_EXTENSIONS=${PINNED_NPM_LIST}`,
    `PI_CLI_PKG=${PINNED_CLI}`,
    `PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`,
    ...seamValues("seam_dockerfile_render_values"),
  ]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(goldenBytes("Dockerfile.golden")), "Dockerfile render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile tracks the live provisioned copy with the pins recovered from it (freshness)", () => {
  const live = join(LIVE, "Dockerfile");
  if (!existsSync(live)) return;
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.tpl"), [
    ...bakedValues(),
    `NPM_EXTENSIONS=${recoverLiveValue(live, "extension install list", LIVE_EXTENSIONS)}`,
    `PI_CLI_PKG=${recoverLiveValue(live, "pi CLI install", LIVE_CLI)}`,
    `PROVIDER_KEY_NAMES=${recoverLiveValue(live, "provider-key unset", LIVE_PROVIDER_KEYS)}`,
    ...seamValues("seam_dockerfile_render_values"),
  ]);
  try {
    assert.ok(
      Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile diverged from the current template render at its own pins — re-run: ./bin/init-repo.sh . --skip-build",
    );
  } finally {
    cleanup();
  }
});

test("entrypoint.sh renders byte-identical to its golden (+ #364 seam-contract placeholders)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "entrypoint.sh.tpl"), seamValues("seam_entrypoint_render_values"));
  try {
    assert.ok(bytes.equals(goldenBytes("entrypoint.sh.golden")), "entrypoint.sh render drifted from the frozen golden");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "entrypoint.sh"))), "entrypoint.sh render diverged from the live provisioned copy");
  } finally {
    cleanup();
  }
});

test("#244: every tmux client path grants the utf8 terminal feature (glyph corruption regression guard)", () => {
  const ep = readFileSync(join(TPL_DIR, "entrypoint.sh.tpl"), "utf8");
  assert.ok(
    ep.includes('set -as terminal-features ",*:utf8"'),
    "entrypoint.sh.tpl lost the server-side utf8 terminal feature — #244 glyph corruption returns",
  );
  const tui = readFileSync(join(TUI_RUN_SRC, "tui.mts.tpl"), "utf8");
  assert.ok(
    tui.includes("tmux -L pi-work -u attach") && tui.includes("tmux -L pi-work -u new-session"),
    "tui-run/src/tui.mts.tpl wrap lost the client-side -u flag on a tmux invocation — #244 glyph corruption returns",
  );
  const piWork = readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8");
  assert.ok(
    piWork.includes("exec tmux -L pi-work -u new-session -A -s pi-work pi"),
    "piwork.sh.tpl pi-work spawner lost the client-side -u flag — #244 glyph corruption returns",
  );
});

test("#332: every herdr CLI invocation in tui.mts carries a timeout (wedged-CLI session-freeze regression guard)", () => {
  const tui = readFileSync(join(TUI_RUN_SRC, "tui.mts.tpl"), "utf8");
  assert.ok(tui.includes("const HERDR_CLI_TIMEOUT_MS = "), "the shared herdr CLI timeout constant must be defined in tui-run/src/tui.mts.tpl");
  const sites = tui.match(/spawnSync\("herdr"[^\n]*/g) ?? [];
  assert.ok(sites.length >= 2, `expected the startup probe and the ladder's herdrRun call site, found ${sites.length}`);
  for (const site of sites) {
    assert.ok(
      site.includes("timeout: HERDR_CLI_TIMEOUT_MS"),
      `herdr CLI call without a timeout — a wedged CLI would freeze the whole interactive session: ${site}`,
    );
  }
});

test("#337/#357: pi-work never sources .sandcastle/.env — every container-env value arrives via the launcher's forwards", () => {
  const piWork = readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8");
  assert.ok(!piWork.includes(".sandcastle/.env"), "pi-work must not reference .sandcastle/.env at all (#357: the credential-proxy store's forwards.env is the one value source — a sourced .env could clobber the forwarded GH_TOKEN/TAILSCALE_AUTHKEY)");
  assert.ok(!piWork.includes('set -a'), "no set -a source block may remain — the filtered-.env copy is gone");
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(!golden.includes(".sandcastle/.env"), "the frozen golden must carry the same absence");
});

function piWorkBodies() {
  return readFileSync(join(TPL_DIR, "piwork.sh.tpl"), "utf8").split("\n").filter((line) => line !== "");
}

function piWorkBlock() {
  const bodies = piWorkBodies();
  const start = bodies.findIndex((body) => body.startsWith("if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ]"));
  const end = bodies.findIndex((body) => body === "fi");
  return bodies.slice(start, end + 1).join("\n");
}

function probePiWork(block, models) {
  const dir = mkdtempSync(join(tmpdir(), "piwork-unset-"));
  const modelsPath = join(dir, "models.json");
  try {
    if (models === null) {
      rmSync(modelsPath, { force: true });
    } else {
      writeFileSync(modelsPath, models);
    }
    const script = block.replaceAll("__PROVIDER_KEY_NAMES__", PROVIDER_KEY_NAMES)
      .replaceAll("__SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__", modelsPath)
      + '\nprintf "%s=%s\\n" GREENPT_API_KEY "$GREENPT_API_KEY"\n';
    const run = spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, GREENPT_API_KEY: "AMBIENT-LEAK-VALUE" },
    });
    assert.equal(run.status, 0, `pi-work block failed to run: ${run.stderr}`);
    return {
      env: Object.fromEntries(
        run.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      ),
      stderr: run.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#334/#357: pi-work's shape-check block is extractable from the tpl and unsets the launcher's rendered provider-key names", () => {
  const bodies = piWorkBodies();
  const start = bodies.findIndex((body) => body.startsWith("if [ -r __SEAM_WORKSPACE__/__SEAM_MODELS_HOST_REL__ ]"));
  const end = bodies.findIndex((body) => body === "fi");
  assert.ok(start > -1 && end > start, "could not extract the pi-work shape-check block from Dockerfile.tpl");
  const unsetLine = bodies.find((body) => body.trim().startsWith("unset "));
  assert.ok(unsetLine && unsetLine.includes("__PROVIDER_KEY_NAMES__"), "the unset list must be rendered from the launcher's provider-key names");
});

test("#334/#357: the pi-work shape check first requires a READABLE models.json, then anchors the sentinel to the exact apiKey field", () => {
  const bodies = piWorkBodies();
  const condLine = bodies.find((body) => body.includes("apiKey") && body.includes("no key required"));
  assert.ok(condLine && condLine.includes("[ -r "), "the shape check must first require a READABLE models.json — an unreadable file is an unknown state, not a legacy answer");
  assert.ok(condLine && condLine.includes('\\"apiKey\\": *\\"no key required\\"'), "the sentinel must be anchored to the exact apiKey field — a bare substring grep fires the unset on a near-miss file and silently strips keys in a legacy workspace");
});

test("#334/#357: pi-work recognizes legacy AFFIRMATIVELY by the $-led apiKey ref, and the unrecognized branch is reachable and loud on stderr", () => {
  const bodies = piWorkBodies();
  const refLine = bodies.find((body) => body.includes("elif"));
  assert.ok(refLine && refLine.includes(String.raw`\\\"apiKey\\\": *\\\"\\\$`), "legacy must be recognized AFFIRMATIVELY (a $-led apiKey ref, double-escaped so grep receives \\\$ instead of a trailing-anchor $), not as the fall-through of 'not the sentinel' — otherwise a future sentinel spelling silently lands in the don't-unset branch");
  const warnLine = bodies.find((body) => body.includes("neither proxy-shaped nor"));
  assert.ok(warnLine && warnLine.includes(">&2") && warnLine.includes("variable-ref"), "the unrecognized state must be loud on stderr — fail-open by design, never silently");
  const elseLine = bodies.find((body) => body === "else");
  assert.ok(elseLine, "the unrecognized branch must be reachable — sentinel / $-ref / else, with no silent fall-through");
});

test("#334/#357: proxy-shaped models.json unsets the ambient provider key before pi execs — and the positive shape is silent", () => {
  const sentinelModels = JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } });
  const proxied = probePiWork(piWorkBlock(), sentinelModels);
  assert.equal(proxied.env.GREENPT_API_KEY, "", "proxy-shaped models.json → the ambient key must be unset before pi execs (the last-resort net under the launcher refusal)");
  assert.equal(proxied.stderr, "", "the positive proxy shape is silent — the warning is for the unknown state only");
});

test("#334/#357: ref-shaped (${VAR}) models.json keeps the ambient key — legacy pi resolves it from its env, silently", () => {
  const legacyModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } });
  const legacy = probePiWork(piWorkBlock(), legacyModels);
  assert.equal(legacy.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "ref-shaped (${VAR}) models.json → the unset must not fire: legacy pi resolves ${GREENPT_API_KEY} from its env and would break");
  assert.equal(legacy.stderr, "", "a positively-legacy workspace is a known state — no warning (the launcher's legacy warning owns loudness there)");
});

test("#334/#357: a bare $VAR ref is also a positively-legacy ref shape — the unset must not fire, silently", () => {
  const legacyBareModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "$GREENPT_API_KEY", models: [] } } });
  const legacyBare = probePiWork(piWorkBlock(), legacyBareModels);
  assert.equal(legacyBare.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "$VAR-without-braces is also a positively-legacy ref shape → silent");
  assert.equal(legacyBare.stderr, "");
});

test("#334/#357: a near-miss file (sentinel as substring of another value or field) must not fire the unset — unrecognized is told aloud", () => {
  const nearMissModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "definitely not no key required later", models: [] } }, note: "no key required" });
  const nearMiss = probePiWork(piWorkBlock(), nearMissModels);
  assert.equal(nearMiss.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "a near-miss file (sentinel as substring of another value or field) must NOT fire the unset");
  assert.match(nearMiss.stderr, /neither proxy-shaped nor/, "an unrecognized models.json must say so — it is not silently treated as legacy");
});

test("#334/#357: a literal embedded apiKey (the pre-proxy horror shape) must not fire the unset — loud, not silent", () => {
  const embeddedModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "sk-EMBEDDED-LEAK-SHAPE", models: [] } } });
  const embedded = probePiWork(piWorkBlock(), embeddedModels);
  assert.equal(embedded.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "a literal embedded apiKey (the pre-proxy horror shape) must not fire the unset");
  assert.match(embedded.stderr, /neither proxy-shaped nor/, "an embedded-key models.json is an unrecognized state — loud, not silent");
});

test("#334/#357: unreadable models.json fails open (the unset cannot fire) and the unknown state says so on stderr", () => {
  const unknown = probePiWork(piWorkBlock(), null);
  assert.equal(unknown.env.GREENPT_API_KEY, "AMBIENT-LEAK-VALUE", "unreadable models.json → fail-open (the unset cannot fire)");
  assert.match(unknown.stderr, /unreadable or neither proxy-shaped nor/, "the unknown state must say so on stderr instead of defaulting silently");
});

test("#334/#357: the frozen golden bakes the same conditional unset with the rendered names and the loud unrecognized-state warning", () => {
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(golden.includes("'  unset GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY'"), "the frozen golden must bake the same conditional unset with the same rendered names");
  assert.ok(golden.includes("neither proxy-shaped nor") && golden.includes("variable-ref"), "the frozen golden must bake the loud unrecognized-state warning");
});

test("#334/#357: the baked pi-work unset set equals the launcher's store-derived names (cross-pin)", () => {
  const baked = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8")
    .split("\n").filter((l) => /^ *' {2}unset [A-Z0-9_ ]+' \\$/.test(l))
    .map((l) => l.trim().replace(/^'/, "").replace(/' \\$/, "").trim().replace(/^unset /, "").trim().split(/\s+/))
    .flat().sort();
  assert.ok(baked.length > 0, "Dockerfile.golden lost the #334 conditional unset");
  assert.deepEqual(baked, [...PROVIDER_KEY_NAMES.split(" ")].sort(), "the image-baked unset names must equal the rendered provider-key names");
  const tuiGolden = readFileSync(join(FIXTURES, "tui.sh.golden"), "utf8");
  assert.match(tuiGolden, /^launcher_preflight$/m, "the golden launcher must call the no-arg shared preflight (#357: the store derives the names at launch)");
});

test("every template file has a frozen golden (and vice versa)", () => {
  const tpls = ["afk.sh.tpl", "Dockerfile.afk.tpl", "tui.sh.tpl", "SETUP_ISSUE_TRACKER.md.tpl", "Dockerfile.tpl", "entrypoint.sh.tpl"];
  for (const t of tpls) {
    const g = t.replace(/\.tpl$/, ".golden");
    assert.ok(existsSync(join(TPL_DIR, t)), `template missing: ${t}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
  const folderSources = [
    [HERDR_SRC, "herdr/herdr-working.mjs", "herdr/src"],
    ...BROKER_MODULES.map((name) => [HERDR_SRC, name, "herdr/src"]),
    [HERDR_SRC, "herdr/herdr-ladder.mjs", "herdr/src"],
    ...["herdr/herdr-ladder-wire.mjs", "herdr/herdr-ladder-tier.mjs", "herdr/herdr-ladder-channel.mjs"].map((name) => [HERDR_SRC, name, "herdr/src"]),
    [TUI_RUN_SRC, "tui.mts.tpl", "tui-run/src"],
  ];
  for (const [srcDir, s, rel] of folderSources) {
    const g = `${s.split("/").pop().replace(/\.tpl$/, "")}.golden`;
    assert.ok(existsSync(join(srcDir, s)), `folder source missing: ${rel}/${s}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
});
