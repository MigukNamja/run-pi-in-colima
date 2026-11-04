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

test("every template file has a frozen golden (and vice versa)", () => {
  const tpls = ["afk.sh.tpl", "Dockerfile.afk.tpl", "tui.sh.tpl", "herdr-working.mjs.tpl", "herdr-broker.mjs.tpl", "herdr-ladder.mjs.tpl", "SETUP_ISSUE_TRACKER.md.tpl", "tui.mts.tpl", "Dockerfile.tpl", "entrypoint.sh.tpl"];
  for (const t of tpls) {
    const g = t.replace(/\.tpl$/, ".golden");
    assert.ok(existsSync(join(TPL_DIR, t)), `template missing: ${t}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
});
