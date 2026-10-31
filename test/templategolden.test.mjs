// Golden byte-fidelity pins for template rendering (issue #61, ADR-0004
// amendment 2026-10-18). The installer's generated payloads moved from
// heredocs in bin/init-repo.sh to template files in bin/lib/tpl/ — six at
// the refactor; herdr-ladder.mjs joined as a born-template seventh with the
// degraded ladder (build ticket #67) and entrypoint.sh as the eighth with
// ADR-0007 (born-template, no placeholders). The rendered bytes of the heredoc
// migrants MUST stay identical to what the heredoc generator produced:
// the image-input hashes cover the rendered Dockerfile/entrypoint and
// .image-build-hash is compared byte-exactly, so any drift forces a pointless
// rebuild of both images on every user's next run.
//
// The goldens in test/fixtures/templates/*.golden were captured from the
// heredoc generator's output BEFORE the refactor (the tui.mts and Dockerfile
// goldens carry the provisioning-time values frozen below: this repo's last
// provisioning — MODEL/THINKING/IMAGE and the pinned extension list; the
// advisor block is gone (ADR-0007: config is mounted, not baked).
// Blessing a new golden is a deliberate act: diff the render against the old
// generator output, confirm the byte change is intended, and accept that
// users rebuild their images.
//
// Also asserted: the six regenerated-every-run artifacts converge with the
// live provisioned copies in THIS repo (self-hosting proof) — the ladder's
// live-copy check rides in its golden test below, tui.mts and Dockerfile
// carry frozen provisioning values. The seventh, SETUP_ISSUE_TRACKER.md, is
// written only-if-absent — a stale live copy is legitimate and is
// deliberately NOT asserted against the template.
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

// Provisioning-time values as frozen at capture time (2026-10-18). If the
// generator's value sources change (NPM_EXTENSIONS), these
// constants change with them — and the goldens get re-blessed together.
// #92: the qualified model reference — resolved against the copied
// provider set at install time and baked into the launcher. Re-blessed
// together with the golden and the live .sandcastle/tui.mts.
const MODEL_REF = "greenpt/glm-5.3-flash";
const THINKING = "medium";
const IMAGE = "sandcastle:run-pi-in-colima";
// The launcher templates' required-key list is baked at render time from the
// parse owner (#90, copy-all since #91); frozen here like the other
// provisioning-time values — these are the names THIS repo's models.json
// derives (greenpt + tensorx). A different value re-renders the launchers →
// goldens get re-blessed together with it.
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

// ADR-0010 (#153): the Dockerfiles are PINNED renders — the extension list
// and the pi CLI spec carry the host's installed versions as build inputs.
// Two assertions, two different jobs:
//   1. DETERMINISM (frozen golden): render with SYNTHETIC pins → byte-stable
//      golden fixture. Proves the substitution surface without freezing any
//      host's versions — a host pi update never forces a re-bless.
//   2. FRESHNESS (live copy): render through the REAL pimirror values for
//      the current host → must equal the live provisioned file. Survives
//      host updates; fails only while the provision is stale.
const PINNED_CLI = "@earendil-works/pi-coding-agent@9.9.9";
const PINNED_NPM_LIST = NPM_EXTENSIONS.map((p) => `"${p}@9.9.9"`).join(" ") + " ";

// The ADR-0010 render stamp for a Dockerfile template: the installer appends
// the template's sha256 (shipped constant in pimirror.sh, CI-freshness-
// enforced) to every rendered file, and the launchers refuse a stale stamp.
// The goldens carry the stamp too — a template edit fails the freshness test
// AND the golden test, forcing one deliberate re-bless with the change.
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

// The real pimirror values for the CURRENT host — the same module the
// installer and both launchers source (bash probe, not a JS re-implementation).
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

// Render tpl → dst via the real bash function (same bytes the installer gets).
// The launcher templates' refusal sentences live in bin/lib/sentences.sh
// (#170) — every renderer feeds the table, so the byte-compares below pin
// table values to the frozen goldens (an edited value fails here and takes
// the re-bless ritual).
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
  // #91: the guard block is a render-time placeholder (one delete line per
  // parsed provider name + GH_TOKEN + the launcher-scoped TAILSCALE_AUTHKEY
  // from #219), frozen here in lockstep with PROVIDER_KEY_NAMES.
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
  // #127: the AFK image's Dockerfile source of truth moved from the installer's
  // inline sed+heredoc+awk assembly to bin/lib/tpl/Dockerfile.afk.tpl, rendered
  // by the SAME single rendering path as the interactive Dockerfile. ADR-0010:
  // the golden freezes a SYNTHETIC CLI pin — the live pin is asserted below.
  const { bytes, cleanup } = render(join(TPL_DIR, "Dockerfile.afk.tpl"), [`PI_CLI_PKG=${PINNED_CLI}`]);
  try {
    assert.ok(Buffer.concat([bytes, Buffer.from(pimirrorStamp("Dockerfile.afk.tpl"))]).equals(goldenBytes("Dockerfile.afk.golden")), "Dockerfile.afk render drifted from the frozen golden");
  } finally {
    cleanup();
  }
});

test("Dockerfile.afk tracks the live provisioned copy through the real host pin (freshness)", () => {
  // ADR-0010: the live file's pin equals what the current host renders — a
  // host `pi update` without a re-provision/launch breaks this (by design:
  // the suite flags the stale provision). The rendered file is an untracked
  // derived artifact, so a fresh clone has none — that state is a FACT the
  // test asserts (absent), not a skip: CI's no-skip verdict (#139) must keep
  // holding offline, and the convergence half still bites on provisioned repos.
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
  // ADR-0007: no ADVISOR_BLOCK param — the Dockerfile no longer takes one.
  // ADR-0010: the golden freezes SYNTHETIC pins; the live pin set below.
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
  // Same untracked-derived-artifact rule as the .afk twin above: absent on a
  // fresh clone (asserted as a fact, never skipped), convergent when provisioned.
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
  // The underscore-glyph bug (#244) returns if ANY of these disappears:
  //   - entrypoint-written .tmux.conf: the server-side `utf8` terminal feature
  //     (tty_check_codeset() otherwise paints non-ASCII as `_` with SGR intact)
  //   - tui.mts.tpl wrap + Dockerfile.tpl pi-work: `tmux -L pi-work -u ...` on
  //     both client spawners, covering --attach onto a pre-existing server whose
  //     .tmux.conf predates the fix (#236 shape). Byte-goldens pin these lines
  //     too, but this test names the invariant instead of failing on drift.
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

test("every template file has a frozen golden (and vice versa)", () => {
  const tpls = ["afk.sh.tpl", "Dockerfile.afk.tpl", "tui.sh.tpl", "herdr-working.mjs.tpl", "herdr-broker.mjs.tpl", "herdr-ladder.mjs.tpl", "SETUP_ISSUE_TRACKER.md.tpl", "tui.mts.tpl", "Dockerfile.tpl", "entrypoint.sh.tpl"];
  for (const t of tpls) {
    const g = t.replace(/\.tpl$/, ".golden");
    assert.ok(existsSync(join(TPL_DIR, t)), `template missing: ${t}`);
    assert.ok(existsSync(join(FIXTURES, g)), `golden missing: ${g}`);
  }
});
