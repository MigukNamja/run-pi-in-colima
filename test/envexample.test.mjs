// Seam: the installer's .env.example rewrite policy (issue #37, M4) —
// extracted to bin/lib/envexample.sh, sourced by bin/init-repo.sh, so it is
// exercisable offline: pure text files in a temp dir, no keys, no docker.
//
// Spec, independent of the implementation — reconciles spec §6's mandated
// idempotent rewrite with the setup doc (.sandcastle/SETUP_ISSUE_TRACKER.md
// §3), which directs custom-tracker users to put their real env-var names
// into .env.example's TODO block:
//   - the canonical header (everything through the issue-tracker marker
//     line) is ENFORCED on every run — canonical-template changes propagate
//     and cannot re-diverge (this is what unblocks the GH_TOKEN docs fix,
//     #38);
//   - the issue-tracker block (marker line to EOF) is USER-OWNED: preserved
//     verbatim across re-runs;
//   - pre-marker files (every provisioning before #37): the tail after the
//     `GH_TOKEN=` line is the would-be block — preserved under the marker
//     unless it is byte-identical to the canonical TODO block (pristine old
//     files normalize to the new canonical shape);
//   - a file without a locatable `GH_TOKEN=` anchor is rewritten canonically
//     (unrecognized shape — spec §6 enforcement wins).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "envexample.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const KEYGATE = resolve(import.meta.dirname, "..", "bin", "lib", "keygate.sh");

// The issue-tracker marker: detection in the lib is prefix-based, so the
// exact tail wording is free — the prefix is the contract.
const MARKER_PREFIX = "# --- issue-tracker env vars";
const MARKER =
  "# --- issue-tracker env vars: the block below is USER-OWNED — the installer preserves it across re-runs (#37) ---";

// Canonical template (the installer's $ENV_TEMPLATE shape, hand-derived):
// fixed header + marker + the TODO block the setup doc tells users to edit.
const CANONICAL = [
  "# Copied provider key (declared by your models.json as ${GREENPT_API_KEY}) — REQUIRED:",
  "# paste the real key (0600, gitignored; the installer never writes this file).",
  "GREENPT_API_KEY=",
  "# Tailscale auth key (bin/tui.sh sandbox + bin/chief.sh chief) — REQUIRED:",
  "# both launchers refuse to start until this holds a real key. Create a REUSABLE, EPHEMERAL",
  "# key tagged tag:sandbox-agent-tag in the Tailscale admin console:",
  "#   https://login.tailscale.com/admin/settings/keys",
  "# The node is ephemeral: it leaves the tailnet when the container",
  "# stops. Keep the tag:sandbox-agent-tag ACL scoped to only the peers a sandbox should",
  "# reach. Rotation: paste a fresh key here, then relaunch bin/tui.sh or bin/chief.sh.",
  "TAILSCALE_AUTHKEY=",
  "# The sandbox's ONE GitHub credential (ADR-0012) — required: every provisioning",
  "# ships the AFK slice (github-issues tracker + bin/afk.sh), and git inside the",
  "# sandbox (push/fetch over HTTPS) rides this same token via the baked credential",
  "# helper. Use a FINE-GRAINED PAT, not a classic one and not gh CLI's gho_ token:",
  "#   https://github.com/settings/personal-access-tokens/new",
  "#   Repository access: only this repository",
  "#   Permissions: Issues = Read and write, Contents = Read AND write (git push)",
  "#                (Metadata is implied), Actions = Read-only, to read",
  "#                workflow-run status from inside",
  "# Keep it scoped to this repo: it is the only credential the sandbox holds.",
  "GH_TOKEN=",
  MARKER,
  "# TODO: add any env vars your issue tracker needs (e.g. an API token).",
  "# See .sandcastle/SETUP_ISSUE_TRACKER.md",
  "",
].join("\n");

// Pre-#37 canonical shape: no marker line.
const OLD_CANONICAL = CANONICAL.split("\n").filter((l) => l !== MARKER).join("\n");

function write_example(existing, canonical) {
  return spawnSync(
    "bash",
    ["-c", 'source "$LIB" && write_env_example "$1" "$2"', "write_env_example", existing, canonical],
    { encoding: "utf8", env: { ...process.env, LIB } },
  );
}

function withExample(content, fn) {
  const dir = mkdirSync(join(tmpdir(), "envexample-"), { recursive: true });
  const f = join(dir, ".env.example");
  if (content !== null) writeFileSync(f, content);
  try {
    return fn(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("fresh install (file absent): full canonical template written", () => {
  withExample(null, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "canonical");
    assert.equal(readFileSync(f, "utf8"), CANONICAL);
  });
});

test("idempotent: a canonical .env.example is byte-identical after a rewrite", () => {
  withExample(CANONICAL, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(readFileSync(f, "utf8"), CANONICAL, "re-run must not change a canonical file");
  });
});

test("pre-marker pristine file (every provisioning before #37) normalizes to the new canonical shape", () => {
  withExample(OLD_CANONICAL, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "normalized");
    assert.equal(readFileSync(f, "utf8"), CANONICAL);
  });
});

test("THE BUG: a simulated user edit to the TODO block survives a gate rewrite", () => {
  const USER_BLOCK = ["# Jira creds (custom tracker)", "JIRA_TOKEN=", "JIRA_HOST=example.atlassian.net", ""].join("\n");
  const edited = OLD_CANONICAL.replace(
    "# TODO: add any env vars your issue tracker needs (e.g. an API token).\n# See .sandcastle/SETUP_ISSUE_TRACKER.md\n",
    USER_BLOCK,
  );
  assert.ok(!edited.includes("# TODO:"), "fixture must look user-edited");
  withExample(edited, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "preserved");
    const out = readFileSync(f, "utf8");
    for (const line of USER_BLOCK.trimEnd().split("\n")) {
      assert.ok(out.includes(line), `user line lost: ${line}`);
    }
    assert.ok(out.startsWith(CANONICAL.split(MARKER)[0]), "canonical header must still be enforced");
    assert.ok(out.includes(MARKER), "user block must sit under the marker after the rewrite");
  });
});

test("post-#37 file with a stale header + edited block: header canonicalized, user block survives", () => {
  // The #38-unblock property: stale GH_TOKEN wording (older installer) is
  // corrected by the rewrite while the user's issue-tracker block persists.
  const stale = [
    "# GreenPT (OpenAI-compatible) — REQUIRED: paste a DEDICATED low-limit key.",
    "GREENPT_API_KEY=",
    "# GitHub token for the in-container gh CLI — required for AFK (github-issues);",
    "# optional interactively (only needed if you switch the tracker to github-issues).",
    "GH_TOKEN=",
    MARKER,
    "# Linear creds",
    "LINEAR_API_KEY=",
    "",
  ].join("\n");
  withExample(stale, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "preserved");
    const out = readFileSync(f, "utf8");
    assert.ok(out.includes("required: every provisioning"), "stale header wording must be canonicalized");
    assert.ok(!out.includes("optional interactively"), "stale header wording must be gone");
    assert.ok(out.includes("LINEAR_API_KEY="), "user issue-tracker block must survive");
    assert.ok(out.includes("# Linear creds"), "user comment must survive");
  });
});

test("user lines appended after the canonical TODO block are preserved", () => {
  const appended = CANONICAL + "# my extra var\nMY_TRACKER_URL=\n";
  withExample(appended, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "preserved");
    assert.equal(readFileSync(f, "utf8"), appended, "appended user lines must survive verbatim");
  });
});

test("unrecognized shape (no GH_TOKEN= anchor): full canonical rewrite (spec §6 wins)", () => {
  withExample("hello\nworld\n", (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "canonical");
    assert.equal(readFileSync(f, "utf8"), CANONICAL);
  });
});

test("file truncated right after GH_TOKEN=: canonical TODO block restored", () => {
  withExample("GREENPT_API_KEY=\nGH_TOKEN=\n", (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "canonical");
    assert.equal(readFileSync(f, "utf8"), CANONICAL);
  });
});

test("user file without a trailing newline: block preserved, output newline-terminated", () => {
  // Old-shape file whose user-edited tail has no trailing newline.
  const edited = OLD_CANONICAL.replace(/\.md\n$/, ".md") + "\n# my var\nMY_TOKEN=";
  withExample(edited, (f) => {
    const r = write_example(f, CANONICAL);
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "preserved");
    const out = readFileSync(f, "utf8");
    assert.ok(out.endsWith("\n"), "output must be newline-terminated");
    assert.ok(out.includes("MY_TOKEN="), "user line must survive");
  });
});

test("canonical template without a marker line is rejected loudly (fail-closed)", () => {
  withExample(OLD_CANONICAL, (f) => {
    const r = write_example(f, OLD_CANONICAL); // no marker in canonical
    assert.notEqual(r.status, 0, "missing marker in the canonical template must fail");
    assert.ok(r.stderr.includes("marker"), "the failure must name the problem");
    assert.equal(readFileSync(f, "utf8"), OLD_CANONICAL, "the existing file must be untouched on failure");
  });
});

test("the key-gate phase sources the lib, its template carries the marker, and the unconditional rewrite is gone", () => {
  // #131: the template assembly + rewrite moved into the key-gate phase module;
  // #154 then removed the installer's vestigial source line (the installer
  // calls nothing from this lib — the phase sources its own dependencies).
  const src = readFileSync(INSTALLER, "utf8");
  const lib = readFileSync(LIB, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /^source "\$KEYGATE_DIR\/envexample\.sh"/m, "the key-gate phase must source bin/lib/envexample.sh");
  assert.match(lib, /canonical_env_template\(\)/, "the canonical assembly lives beside the writer, fed by the parse owner (#90)");
  assert.match(phase, /canonical_env_template "\$PK_REQUIRED_LIST"/, "the key-gate phase must assemble the template from the parse-derived names");
  assert.ok(lib.includes(MARKER_PREFIX), "canonical template must carry the issue-tracker marker");
  assert.match(phase, /write_env_example "\$ENV_EXAMPLE" "\$ENV_TEMPLATE"/, "gate must rewrite .env.example via the policy lib");
  assert.ok(
    !src.includes('> "$ENV_EXAMPLE"   # idempotent rewrite, no secrets'),
    "the old unconditional `printf > $ENV_EXAMPLE` rewrite must be gone",
  );
});

// --- canonical_env_template (issue #90): the canonical template assembled
// --- from the parse owner's names — a one-name list renders the exact bytes
// --- the installer's old static heredoc produced (no .env.example drift, no
// --- forced image rebuilds). -----------------------------------------------

function canonical(names) {
  return spawnSync(
    "bash",
    ["-c", 'source "$LIB" && canonical_env_template "$1"', "canonical_env_template", names],
    { encoding: "utf8", env: { ...process.env, LIB } },
  );
}

test("canonical_env_template with GREENPT_API_KEY renders the exact heredoc bytes", () => {
  const r = canonical("GREENPT_API_KEY");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, CANONICAL, "the canonical bytes drifted from the pinned shape");
});

test("canonical_env_template output feeds write_env_example cleanly (fresh install)", () => {
  withExample(null, (f) => {
    const tpl = canonical("GREENPT_API_KEY").stdout;
    const r = write_example(f, tpl);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /canonical/);
    assert.equal(readFileSync(f, "utf8"), tpl, "the written .env.example must be the canonical text");
  });
});

test("canonical_env_template renders one provider block per name; the fixed tail is name-independent", () => {
  const r = canonical("OTHER_KEY");
  assert.equal(r.status, 0, r.stderr);
  const tail = (s) => s.slice(s.indexOf("# GitHub token"));
  assert.match(
    r.stdout,
    /^# Copied provider key \(declared by your models\.json as \$\{OTHER_KEY\}\) — REQUIRED:\n# paste the real key \(0600, gitignored; the installer never writes this file\)\.\nOTHER_KEY=\n/,
    "one generic provider block per name",
  );
  assert.equal(tail(r.stdout), tail(CANONICAL), "GH_TOKEN block, marker and TODO block must not move");
});

test("canonical_env_template with two names (#91 copy-all): blocks in order, generic wording", () => {
  const r = canonical("GREENPT_API_KEY TENSORX_API_KEY");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    [
      "# Copied provider key (declared by your models.json as ${GREENPT_API_KEY}) — REQUIRED:",
      "# paste the real key (0600, gitignored; the installer never writes this file).",
      "GREENPT_API_KEY=",
      "# Copied provider key (declared by your models.json as ${TENSORX_API_KEY}) — REQUIRED:",
      "# paste the real key (0600, gitignored; the installer never writes this file).",
      "TENSORX_API_KEY=",
      "# Tailscale auth key (bin/tui.sh sandbox + bin/chief.sh chief) — REQUIRED:",
      "# both launchers refuse to start until this holds a real key. Create a REUSABLE, EPHEMERAL",
      "# key tagged tag:sandbox-agent-tag in the Tailscale admin console:",
      "#   https://login.tailscale.com/admin/settings/keys",
      "# The node is ephemeral: it leaves the tailnet when the container",
      "# stops. Keep the tag:sandbox-agent-tag ACL scoped to only the peers a sandbox should",
      "# reach. Rotation: paste a fresh key here, then relaunch bin/tui.sh or bin/chief.sh.",
      "TAILSCALE_AUTHKEY=",
      "# The sandbox's ONE GitHub credential (ADR-0012) — required: every provisioning",
      "# ships the AFK slice (github-issues tracker + bin/afk.sh), and git inside the",
      "# sandbox (push/fetch over HTTPS) rides this same token via the baked credential",
      "# helper. Use a FINE-GRAINED PAT, not a classic one and not gh CLI's gho_ token:",
      "#   https://github.com/settings/personal-access-tokens/new",
      "#   Repository access: only this repository",
      "#   Permissions: Issues = Read and write, Contents = Read AND write (git push)",
      "#                (Metadata is implied), Actions = Read-only, to read",
      "#                workflow-run status from inside",
      "# Keep it scoped to this repo: it is the only credential the sandbox holds.",
      "GH_TOKEN=",
      MARKER,
      "# TODO: add any env vars your issue tracker needs (e.g. an API token).",
      "# See .sandcastle/SETUP_ISSUE_TRACKER.md",
      "",
    ].join("\n"),
    "copy-all renders one generic block per parsed name, in order",
  );
});

// ---------------------------------------------------------------------------
// The SHIPPED example (follow-up to 4cb9f10): .sandcastle/.env.example is repo
// content that the installer rewrites on every run, so it must already be at
// the canonical shape. It was not — 4cb9f10 added the fine-grained-PAT block to
// canonical_env_template without carrying the regenerated example, so the repo
// shipped an example contradicting the code that renders it, and no test said
// so. This guard drives the real template function rather than a copy of its
// text, and takes the provider names from the file itself, so a checkout with
// its own models.json is judged on shape, not on which providers it declares.
// ---------------------------------------------------------------------------
const ROOT_DIR = resolve(import.meta.dirname, "..");
const SHIPPED_EXAMPLE = resolve(ROOT_DIR, ".sandcastle", ".env.example");

function renderCanonical(names) {
  const r = spawnSync("bash", ["-c", 'source "$LIB" && canonical_env_template "$1"', "canonical_env_template", names], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
  assert.equal(r.status, 0, `canonical_env_template failed: ${r.stderr}`);
  return r.stdout;
}

// Names come from above the marker: everything below it is the user-owned
// issue-tracker block, where a `NAME=` line is data, not a provider key.
// GH_TOKEN= and TAILSCALE_AUTHKEY= are the FIXED header blocks (#219), not
// provider-derived names — canonical_env_template renders them itself.
function declaredNames(example) {
  return example
    .split(MARKER_PREFIX)[0]
    .split("\n")
    .filter((l) => /^[A-Z][A-Z0-9_]*=$/.test(l) && l !== "GH_TOKEN=" && l !== "TAILSCALE_AUTHKEY=")
    .map((l) => l.slice(0, -1))
    .join(" ");
}

test("the shipped .env.example is a fixed point of the installer's rewrite", () => {
  const shipped = readFileSync(SHIPPED_EXAMPLE, "utf8");
  const names = declaredNames(shipped);
  assert.ok(names.length > 0, "the shipped example must declare at least one provider key name");
  withExample(shipped, (f) => {
    const r = write_example(f, renderCanonical(names));
    assert.equal(r.status, 0, `write_env_example failed: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "preserved", "the shipped example carries the marker, so its block is preserved verbatim");
    assert.equal(
      readFileSync(f, "utf8"),
      shipped,
      "the installer's rewrite changed the shipped example — regenerate it with canonical_env_template when the template changes",
    );
  });
});
