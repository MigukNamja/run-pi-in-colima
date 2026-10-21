// Seam: GH_TOKEN's SCOPE class (bin/lib/keygate.sh) — ADR-0012 §4 (§5 classifies).
//
// The fine-grained PAT is the sandbox's ONLY credential: it pushes this repo
// and calls its API, and nothing else. The token sitting in .sandcastle/.env
// is what determines the sandbox's real blast radius,
// and the widest kind is the one you get by accident: `gh auth login` leaves a
// gho_ OAuth token that acts as you across every repo you can reach. Nothing in
// the pipeline used to look at the token's shape at all, so a sandbox built
// around a repo-scoped key could still rename every repository you own.
//
// Spec: classify by prefix only (never the value), report fine-grained as fine,
// warn by name on each account-wide class, and never refuse — a working token
// must not block provisioning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");
const ENVCHECK = resolve(ROOT, "bin", "lib", "envcheck.sh");

function bash(script, args = []) {
  return spawnSync("bash", ["-c", script, "x", ...args], {
    encoding: "utf8",
    env: { ...process.env, KEYGATE, ENVCHECK },
  });
}

// Token-shaped literals are assembled at runtime ON PURPOSE: the commit gate's
// github-pat/oauth/app rules fire on the shape, and an allowlist entry here
// would exempt the exact patterns this file exists to classify.
const P = {
  fine: "github" + "_pat_",
  personal: "gh" + "p_",
  oauth: "gh" + "o_",
  user: "gh" + "u_",
  server: "gh" + "s_",
};
const tok = (prefix) => prefix + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

const shape = (token) =>
  bash('info(){ :; }; warn(){ :; }; source "$ENVCHECK"; source "$KEYGATE"; kg_gh_token_shape "$1"', [token]).stdout.trim();

test("token prefixes map to scope classes, and the value is never printed", () => {
  assert.equal(shape(tok(P.fine)), "fine-grained");
  assert.equal(shape(tok(P.personal)), "classic-personal");
  assert.equal(shape(tok(P.oauth)), "classic-oauth", "gh CLI's own login token");
  assert.equal(shape(tok(P.user)), "classic-user-server");
  assert.equal(shape(tok(P.server)), "classic-user-server");
  assert.equal(shape("PASTE_FINE_GRAINED_PAT_HERE"), "unknown");
  assert.equal(shape(""), "unknown");
});

function posture(content) {
  const dir = mkdtempSync(join(tmpdir(), "kgscope-"));
  try {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, content);
    const r = bash(
      'info(){ printf "INFO %s\\n" "$*"; }; warn(){ printf "WARN %s\\n" "$*"; }; source "$ENVCHECK"; source "$KEYGATE"; kg_gh_token_posture "$1"',
      [envFile],
    );
    return { out: r.stdout, status: r.status };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("fine-grained names the KIND, and never asserts the repository selection (#140)", () => {
  const r = posture(`GH_TOKEN=${tok(P.fine)}\n`);
  assert.equal(r.status, 0);
  assert.match(r.out, /fine-grained/, "names the kind it found");
  assert.ok(!/ACCOUNT-WIDE/.test(r.out), "no warning for the right kind");
  // The prefix proves the kind, not the width: a fine-grained PAT can be issued
  // for all repositories. The old text claimed "repo-scoped API access", which
  // the classifier cannot know — the ticket's whole finding.
  assert.ok(
    !/repo-scoped API access/.test(r.out),
    "must not claim the selection was verified — the prefix cannot show which repositories the token is scoped to",
  );
  assert.match(r.out, /selection|cannot see|not verifiable/i, "says what it cannot see");
  assert.match(r.out, /personal-access-tokens/, "and where the selection is settled — the token page, not the sandbox");
});

test("an account-wide token is named, explained, and repaired in the output — but never blocks", () => {
  const r = posture(`GH_TOKEN=${tok(P.oauth)}\n`);
  assert.equal(r.status, 0, "a wide token must not break provisioning");
  assert.match(r.out, /ACCOUNT-WIDE classic-oauth/, "names the class it found");
  assert.match(r.out, /every repo you can reach/, "states the actual capability, not a severity word");
  assert.match(r.out, /personal-access-tokens\/new/, "points at the fix");
  assert.match(r.out, /Issues: Read and write \+ Contents: Read and write \(git push\) \+ Actions:/, "and at the exact permission set");
  assert.ok(!r.out.includes(tok(P.oauth)), "the token value never reaches the output");
  assert.ok(!/gh[opsu]_[A-Za-z0-9]{10,}/.test(r.out), "no token-SHAPED string is echoed — the prefix alone is the point");
});

test("the template asks for a fine-grained PAT and states why a token is still needed", async () => {
  const { readFileSync } = await import("node:fs");
  const tpl = readFileSync(resolve(ROOT, "bin", "lib", "envexample.sh"), "utf8");
  assert.match(tpl, /FINE-GRAINED PAT/);
  assert.match(tpl, /Issues = Read and write, Contents = Read AND write \(git push\)/);
  assert.match(tpl, /Actions = Read-only/, "workflow runs are readable from the sandbox (#138, #139)");
  assert.match(tpl, /the only credential the sandbox holds/, "ADR-0012: the PAT is the ONE credential — git rides it too");
});

test("the README token bullet names the repository selection — the half the installer cannot see (#140)", async () => {
  const { readFileSync } = await import("node:fs");
  const readme = readFileSync(resolve(ROOT, "README.md"), "utf8");
  assert.match(
    readme,
    /Only select repositories[^.]*this repo/,
    "the §Security posture token bullet must instruct: Repository access → Only select " +
      "repositories → this repo. The selection is the one half no code can check — the " +
      "classifier reads the prefix (the kind), never the width — so the instruction is " +
      "where the requirement has to survive (#140)",
  );
});

test("the template's selection line is pinned so it cannot disappear in a reword (#140 regression pin)", async () => {
  const { readFileSync } = await import("node:fs");
  const tpl = readFileSync(resolve(ROOT, "bin", "lib", "envexample.sh"), "utf8");
  assert.match(
    tpl,
    /Repository access: only this repository/,
    "the .env.example template must keep naming the repository selection — the README " +
      "assertion is the red-first half of #140; this pin is green by construction and " +
      "exists so a later reword cannot silently drop the line",
  );
});
