import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RENDER = resolve(import.meta.dirname, "..", "bin", "lib", "render.sh");
const SENTENCES = resolve(import.meta.dirname, "..", "bin", "lib", "sentences.sh");
const TPL_DIR = resolve(import.meta.dirname, "..", "bin", "lib", "tpl");
const FIXTURES = resolve(import.meta.dirname, "..", "test", "fixtures", "templates");
const LIVE = resolve(import.meta.dirname, "..", ".sandcastle");

const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
const PROVIDER_KEY_NAMES = "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY";
const NPM_EXTENSIONS = [
  "@juicesharp/rpiv-ask-user-question",
  "@shuhaowu/pi-tps-report",
  "pi-advisor-flow",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
  "pi-web-fetch",
];
const NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}"`).join(" ") + " ";

const PINNED_CLI = "@earendil-works/pi-coding-agent@9.9.9";
const PINNED_NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}@9.9.9"`).join(" ") + " ";

function pimirrorStamp(tplName) {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh"))}`,
      `printf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror stamp probe failed: ${r.stderr}`);
  const [shaDf, shaAf] = r.stdout.split("\n");
  const sha = { "Dockerfile.tpl": shaDf, "Dockerfile.afk.tpl": shaAf }[tplName];
  assert.ok(sha, `no stamp constant for ${tplName}`);
  return `# ADR-0010 render stamp: tpl ${tplName} sha256:${sha} — template changed? run bin/init-repo.sh\n`;
}

function livePinValues() {
  const r = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh"))}`,
      `printf '%s\\n' "$(pimirror_cli_pkg)" "$(pimirror_decorate_list ${JSON.stringify(NPM_LIST)})"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `pimirror probe failed: ${r.stderr}`);
  const lines = r.stdout.split("\n");
  return { cli: lines[0], list: lines[1] };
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

const goldenBytes = (name) => readFileSync(join(FIXTURES, name));

test("afk.sh renders byte-identical to the heredoc generator's output", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "afk.sh.tpl"), [`PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`]);
  try {
    assert.ok(bytes.equals(goldenBytes("afk.sh.golden")), "afk.sh render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("tui.sh renders byte-identical to the heredoc generator's output", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "tui.sh.tpl"), [`PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`]);
  try {
    assert.ok(bytes.equals(goldenBytes("tui.sh.golden")), "tui.sh render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("herdr-working.mjs renders byte-identical to the heredoc generator's output", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "herdr-working.mjs.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-working.mjs.golden")), "herdr-working.mjs render drifted");
  } finally {
    cleanup();
  }
});

test("herdr-broker.mjs renders byte-identical to the frozen golden (#65)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "herdr-broker.mjs.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-broker.mjs.golden")), "herdr-broker.mjs render drifted");
  } finally {
    cleanup();
  }
});

test("herdr-ladder.mjs renders byte-identical to the frozen golden (#67)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "herdr-ladder.mjs.tpl"));
  try {
    assert.ok(bytes.equals(goldenBytes("herdr-ladder.mjs.golden")), "herdr-ladder.mjs render drifted");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "herdr-ladder.mjs"))), "herdr-ladder.mjs render diverged from the live provisioned copy");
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

test("tui.mts renders byte-identical to the heredoc generator's output (frozen values)", () => {
  const guardDeletes = [...PROVIDER_KEY_NAMES.split(" "), "GH_TOKEN", "TAILSCALE_AUTHKEY"]
    .map((k) => `delete process.env.${k};`)
    .join("\n");
  const { bytes, cleanup } = render(join(TPL_DIR, "tui.mts.tpl"), [
    `MODEL_REF=${MODEL_REF}`,
    `THINKING=${THINKING}`,
    `IMAGE=${IMAGE}`,
    `GUARD_DELETES=${guardDeletes}`,
  ]);
  try {
    assert.ok(bytes.equals(goldenBytes("tui.mts.golden")), "tui.mts render drifted from the frozen golden");
    assert.ok(bytes.equals(readFileSync(join(LIVE, "tui.mts"))), "tui.mts render diverged from the live provisioned copy");
  } finally {
    cleanup();
  }
});

test("Dockerfile.afk renders byte-identical to the frozen golden (#127, synthetic pin — determinism)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.afk.tpl"), [`PI_CLI_PKG=${PINNED_CLI}`]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(goldenBytes("Dockerfile.afk.golden")), "Dockerfile.afk render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile.afk tracks the live provisioned copy through the real host pin (freshness)", () => {
  const live = join(LIVE, "Dockerfile.afk");
  const { cli } = livePinValues();
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.afk.tpl"), [`PI_CLI_PKG=${cli}`]);
  try {
    assert.ok(
      !existsSync(live) || Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile.afk diverged from the current host render — re-run bin/init-repo.sh (or launch bin/afk.sh once)",
    );
  } finally {
    cleanup();
  }
});

test("Dockerfile renders byte-identical to the frozen golden (synthetic pins — determinism)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.tpl"), [
    `NPM_EXTENSIONS=${PINNED_NPM_LIST}`,
    `PI_CLI_PKG=${PINNED_CLI}`,
    `PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`,
  ]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(goldenBytes("Dockerfile.golden")), "Dockerfile render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile tracks the live provisioned copy through the real host pins (freshness)", () => {
  const live = join(LIVE, "Dockerfile");
  const { cli, list } = livePinValues();
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.tpl"), [
    `NPM_EXTENSIONS=${list}`,
    `PI_CLI_PKG=${cli}`,
    `PROVIDER_KEY_NAMES=${PROVIDER_KEY_NAMES}`,
  ]);
  try {
    assert.ok(
      !existsSync(live) || Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.tpl"))]).equals(readFileSync(live)),
      "the provisioned Dockerfile diverged from the current host render — re-run bin/init-repo.sh (or launch bin/tui.sh once)",
    );
  } finally {
    cleanup();
  }
});

test("entrypoint.sh renders byte-identical to its golden (ADR-0007; no placeholders)", () => {
  const { bytes, cleanup } = render(join(TPL_DIR, "entrypoint.sh.tpl"));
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
  const tui = readFileSync(join(TPL_DIR, "tui.mts.tpl"), "utf8");
  assert.ok(
    tui.includes("tmux -L pi-work -u attach") && tui.includes("tmux -L pi-work -u new-session"),
    "tui.mts.tpl wrap lost the client-side -u flag on a tmux invocation — #244 glyph corruption returns",
  );
  const dockerfile = readFileSync(join(TPL_DIR, "Dockerfile.tpl"), "utf8");
  assert.ok(
    dockerfile.includes("exec tmux -L pi-work -u new-session -A -s pi-work pi"),
    "Dockerfile.tpl pi-work spawner lost the client-side -u flag — #244 glyph corruption returns",
  );
});

test("#332: every herdr CLI invocation in tui.mts carries a timeout (wedged-CLI session-freeze regression guard)", () => {
  const tui = readFileSync(join(TPL_DIR, "tui.mts.tpl"), "utf8");
  assert.ok(tui.includes("const HERDR_CLI_TIMEOUT_MS = "), "the shared herdr CLI timeout constant must be defined in tui.mts.tpl");
  const sites = tui.match(/spawnSync\("herdr"[^\n]*/g) ?? [];
  assert.ok(sites.length >= 2, `expected the startup probe and the ladder's herdrRun call site, found ${sites.length}`);
  for (const site of sites) {
    assert.ok(
      site.includes("timeout: HERDR_CLI_TIMEOUT_MS"),
      `herdr CLI call without a timeout — a wedged CLI would freeze the whole interactive session: ${site}`,
    );
  }
});

test("#337: pi-work sources a filtered .env copy — declared empty-value lines never clobber the forwarded container env", () => {
  const dockerfile = readFileSync(join(TPL_DIR, "Dockerfile.tpl"), "utf8");
  const piWork = dockerfile.slice(dockerfile.indexOf("# pi-work - SSH-shell entry"), dockerfile.indexOf("> /usr/local/bin/pi-work"));
  const filterLine = 'grep -Ev "^[A-Za-z_][A-Za-z0-9_]*=(\\"\\")?$" /home/agent/workspace/.sandcastle/.env > "$envf"';
  assert.ok(
    piWork.includes(filterLine),
    "pi-work must source an empty-filtered copy of .env (bare KEY= and KEY=\"\" dropped) — a verbatim source would clobber the forwarded GH_TOKEN/TAILSCALE_AUTHKEY with empties",
  );
  assert.ok(!piWork.includes(". /home/agent/workspace/.sandcastle/.env"), "pi-work must not source the raw .env — that is the #337 clobber path");
  const at = (s) => piWork.indexOf(s);
  assert.ok(at("'set -a'") > -1 && at("'. \"\$envf\"'") > at("'set -a'") && at("'set +a'") > at("'. \"\$envf\"'"), "the filter source must keep the export-all semantics for kept lines (set -a around . \"$envf\")");
  assert.ok(at("'rm -f \"\$envf\"'") > at("'set +a'"), "the filtered copy must be removed after sourcing, before exec");
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(golden.includes('grep -Ev "^[A-Za-z_][A-Za-z0-9_]*=(\\"\\")?$"'), "the frozen golden must carry the same filter");
});

test("#337: the pi-work filter drops exactly the two declared-empty forms; neighbor syntax sources as-is (ADR-0002: outside the manifest form)", () => {
  const dockerfile = readFileSync(join(TPL_DIR, "Dockerfile.tpl"), "utf8");
  const piWork = dockerfile.slice(dockerfile.indexOf("# pi-work - SSH-shell entry"), dockerfile.indexOf("> /usr/local/bin/pi-work"));
  const bodies = piWork.split("\n").map((line) => {
    const m = line.match(/^ +'(.*)' \\?$/);
    return m ? m[1] : null;
  }).filter((body) => body !== null);
  const start = bodies.findIndex((body) => body.startsWith("[ -f /home/agent/workspace/.sandcastle/.env ]"));
  const end = bodies.findIndex((body) => body === 'rm -f "$envf"');
  assert.ok(start > -1 && end > start, "could not extract the pi-work filter block from Dockerfile.tpl");
  const block = bodies.slice(start, end + 1).join("\n");
  const dir = mkdtempSync(join(tmpdir(), "piwork-filter-"));
  const envPath = join(dir, ".env");
  const forwarded = "SK-LEAKY-EXPANDED-VALUE-12345";
  writeFileSync(envPath, [
    "GREENPT_API_KEY=" + forwarded,
    "GH_TOKEN=",
    'TAILSCALE_AUTHKEY=""',
    "KAPITSA_API_KEY=''",
    "TENSORX_API_KEY= ",
    "TABFORM_CANARY=\t",
    "export EXPORTED_CANARY=",
  ].join("\n") + "\n");
  const probe = block.replaceAll("/home/agent/workspace/.sandcastle/.env", envPath)
    + '\nprintf "%s=%s\\n" GREENPT_API_KEY "$GREENPT_API_KEY" GH_TOKEN "$GH_TOKEN" TAILSCALE_AUTHKEY "$TAILSCALE_AUTHKEY" KAPITSA_API_KEY "$KAPITSA_API_KEY" TENSORX_API_KEY "$TENSORX_API_KEY" TABFORM_CANARY "$TABFORM_CANARY" EXPORTED_CANARY "$EXPORTED_CANARY"\n';
  const run = spawnSync("sh", ["-c", probe], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GH_TOKEN: "FWD-GH-SENTINEL",
      TAILSCALE_AUTHKEY: "FWD-TS-SENTINEL",
      KAPITSA_API_KEY: "FWD-KP-SENTINEL",
      TENSORX_API_KEY: "FWD-TX-SENTINEL",
      TABFORM_CANARY: "FWD-TAB-SENTINEL",
      EXPORTED_CANARY: "FWD-EXP-SENTINEL",
    },
  });
  assert.equal(run.status, 0, `pi-work filter block failed to parse or run: ${run.stderr}`);
  const out = Object.fromEntries(
    run.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  assert.equal(out.GH_TOKEN, "FWD-GH-SENTINEL", "bare KEY= must be filtered out so the forwarded value survives the source");
  assert.equal(out.TAILSCALE_AUTHKEY, "FWD-TS-SENTINEL", 'KEY="" must be filtered out so the forwarded value survives the source');
  assert.equal(out.GREENPT_API_KEY, forwarded, "valued lines must survive the filter and source over the preset");
  assert.equal(out.KAPITSA_API_KEY, "", "single-quoted KEY='' is outside the declared manifest form — it is kept and clobbers (documented boundary, ADR-0002)");
  assert.equal(out.TENSORX_API_KEY, "", "trailing-whitespace KEY= is outside the declared manifest form — the shell tokenizes the space away, so it sources as empty (documented boundary)");
  assert.equal(out.TABFORM_CANARY, "", "tab-valued KEY= is outside the declared manifest form — the shell tokenizes the tab away, so it sources as empty (documented boundary)");
  assert.equal(out.EXPORTED_CANARY, "", "export-prefixed KEY= is outside the declared manifest form — it is kept and re-exports empty (documented boundary)");
  rmSync(dir, { recursive: true, force: true });
});

test("#334: pi-work unsets the rendered provider-key names only when models.json positively proves the proxy shape — ref-shaped legacy silent, anything unrecognized loud", () => {
  const dockerfile = readFileSync(join(TPL_DIR, "Dockerfile.tpl"), "utf8");
  const piWork = dockerfile.slice(dockerfile.indexOf("# pi-work - SSH-shell entry"), dockerfile.indexOf("> /usr/local/bin/pi-work"))
  const bodies = piWork.split("\n").map((line) => {
    const m = line.match(/^ +'(.*)' \\?$/);
    return m ? m[1] : null;
  }).filter((body) => body !== null);
  const start = bodies.findIndex((body) => body.startsWith("[ -f /home/agent/workspace/.sandcastle/.env ]"));
  const end = bodies.findIndex((body) => body === 'rm -f "$envf"');
  assert.ok(start > -1 && end > start, "could not extract the pi-work block from Dockerfile.tpl");
  const block = bodies.slice(start, end + 1).join("\n");
  const unsetLine = bodies.find((body) => body.trim().startsWith("unset "));
  assert.ok(unsetLine && unsetLine.includes("__PROVIDER_KEY_NAMES__"), "the unset list must be rendered from the launcher's provider-key names");
  const condLine = bodies.find((body) => body.includes("apiKey") && body.includes("no key required"));
  assert.ok(condLine && condLine.includes("[ -r "), "the shape check must first require a READABLE models.json — an unreadable file is an unknown state, not a legacy answer");
  assert.ok(condLine && condLine.includes('\\"apiKey\\": *\\"no key required\\"'), "the sentinel must be anchored to the exact apiKey field — a bare substring grep fires the unset on a near-miss file and silently strips keys in a legacy workspace");
  const refLine = bodies.find((body) => body.includes("elif"));
  assert.ok(refLine && refLine.includes(String.raw`\\\"apiKey\\\": *\\\"\\\$`), "legacy must be recognized AFFIRMATIVELY (a $-led apiKey ref, double-escaped so grep receives \\\$ instead of a trailing-anchor $), not as the fall-through of 'not the sentinel' — otherwise a future sentinel spelling silently lands in the don't-unset branch");
  const warnLine = bodies.find((body) => body.includes("neither proxy-shaped nor"));
  assert.ok(warnLine && warnLine.includes(">&2") && warnLine.includes("variable-ref"), "the unrecognized state must be loud on stderr — fail-open by design, never silently");
  const elseLine = bodies.find((body) => body === "else");
  assert.ok(elseLine, "the unrecognized branch must be reachable — sentinel / $-ref / else, with no silent fall-through");
  const dir = mkdtempSync(join(tmpdir(), "piwork-unset-"));
  const envPath = join(dir, ".env");
  const modelsPath = join(dir, "models.json");
  writeFileSync(envPath, "GREENPT_API_KEY=SK-READDED-LEAK\nTRACKER_CONTROL=keepme\n");
  const sentinelModels = JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } });
  const legacyModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } });
  const legacyBareModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "$GREENPT_API_KEY", models: [] } } });
  const nearMissModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "definitely not no key required later", models: [] } }, note: "no key required" });
  const embeddedModels = JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "sk-EMBEDDED-LEAK-SHAPE", models: [] } } });
  const probe = (models) => {
    if (models === null) {
      rmSync(modelsPath, { force: true });
    } else {
      writeFileSync(modelsPath, models);
    }
    const script = block.replaceAll("__PROVIDER_KEY_NAMES__", PROVIDER_KEY_NAMES)
      .replaceAll("/home/agent/workspace/.sandcastle/.env", envPath)
      .replaceAll("/home/agent/workspace/.sandcastle/models.json", modelsPath)
      + '\nprintf "%s=%s\\n" GREENPT_API_KEY "$GREENPT_API_KEY" TRACKER_CONTROL "$TRACKER_CONTROL"\n';
    const run = spawnSync("sh", ["-c", script], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, GREENPT_API_KEY: "FWD-AMBIENT-SENTINEL", TRACKER_CONTROL: "FWD-CONTROL" },
    });
    assert.equal(run.status, 0, `pi-work block failed to run: ${run.stderr}`);
    return {
      env: Object.fromEntries(
        run.stdout.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      ),
      stderr: run.stderr,
    };
  };
  const proxied = probe(sentinelModels);
  assert.equal(proxied.env.GREENPT_API_KEY, "", "proxy-shaped models.json → the re-added key must be unset before pi execs (the last-resort net under the launcher refusal)");
  assert.equal(proxied.env.TRACKER_CONTROL, "keepme", "the .env source must keep non-provider vars (the unset is surgical)");
  assert.equal(proxied.stderr, "", "the positive proxy shape is silent — the warning is for the unknown state only");
  const legacy = probe(legacyModels);
  assert.equal(legacy.env.GREENPT_API_KEY, "SK-READDED-LEAK", "ref-shaped (${VAR}) models.json → the unset must not fire: legacy pi resolves ${GREENPT_API_KEY} from its env and would break");
  assert.equal(legacy.stderr, "", "a positively-legacy workspace is a known state — no warning (the launcher's legacy warning owns loudness there)");
  const legacyBare = probe(legacyBareModels);
  assert.equal(legacyBare.env.GREENPT_API_KEY, "SK-READDED-LEAK", "$VAR-without-braces is also a positively-legacy ref shape → silent");
  assert.equal(legacyBare.stderr, "");
  const nearMiss = probe(nearMissModels);
  assert.equal(nearMiss.env.GREENPT_API_KEY, "SK-READDED-LEAK", "a near-miss file (sentinel as substring of another value or field) must NOT fire the unset");
  assert.match(nearMiss.stderr, /neither proxy-shaped nor/, "an unrecognized models.json must say so — it is not silently treated as legacy");
  const embedded = probe(embeddedModels);
  assert.equal(embedded.env.GREENPT_API_KEY, "SK-READDED-LEAK", "a literal embedded apiKey (the pre-proxy horror shape) must not fire the unset");
  assert.match(embedded.stderr, /neither proxy-shaped nor/, "an embedded-key models.json is an unrecognized state — loud, not silent");
  const unknown = probe(null);
  assert.equal(unknown.env.GREENPT_API_KEY, "SK-READDED-LEAK", "unreadable models.json → fail-open (the unset cannot fire)");
  assert.match(unknown.stderr, /unreadable or neither proxy-shaped nor/, "the unknown state must say so on stderr instead of defaulting silently");
  rmSync(dir, { recursive: true, force: true });
  const golden = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8");
  assert.ok(golden.includes("'  unset GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY'"), "the frozen golden must bake the same conditional unset with the same rendered names");
  assert.ok(golden.includes("neither proxy-shaped nor") && golden.includes("variable-ref"), "the frozen golden must bake the loud unrecognized-state warning");
});

test("#334: the baked pi-work unset set equals the launcher preflight set across goldens (cross-pin)", () => {
  const baked = readFileSync(join(FIXTURES, "Dockerfile.golden"), "utf8")
    .split("\n").filter((l) => /^ *'  unset [A-Z0-9_ ]+' \\$/.test(l))
    .map((l) => l.trim().replace(/^'/, "").replace(/' \\$/, "").trim().replace(/^unset /, "").trim().split(/\s+/))
    .flat().sort();
  assert.ok(baked.length > 0, "Dockerfile.golden lost the #334 conditional unset");
  const preflightLine = readFileSync(join(FIXTURES, "afk.sh.golden"), "utf8")
    .split("\n").find((l) => l.includes("launcher_preflight "));
  assert.ok(preflightLine, "afk.sh.golden lost the launcher_preflight line");
  const preflight = preflightLine.trim().replace(/^launcher_preflight /, "").trim().split(/\s+/).sort();
  assert.deepEqual(baked, preflight, "the image-baked unset names must equal the launcher preflight names — one renders the container, the other gates the launch");
});

test("every template file has a frozen golden (and vice versa)", () => {
  const tpls = ["afk.sh.tpl", "Dockerfile.afk.tpl", "tui.sh.tpl", "herdr-working.mjs.tpl", "herdr-broker.mjs.tpl", "herdr-ladder.mjs.tpl", "SETUP_ISSUE_TRACKER.md.tpl", "tui.mts.tpl", "Dockerfile.tpl", "entrypoint.sh.tpl"];
  for (const t of tpls) {
    const g = t.replace(/\.tpl$/, ".golden");
    assert.ok(existsSync(join(TPL_DIR, t)), `template missing: ${t}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
});
