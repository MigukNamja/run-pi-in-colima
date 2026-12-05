import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync, readdirSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { readAllFiles } from "../harness/lib/readall.mjs";
import { nonRepoDir } from "../harness/lib/nonrepodir.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const LIST = join(ROOT, "test", "e2e", "reconcile-listing.sh");
const listing = () => readFileSync(LIST, "utf8");
const LABELS = [
  "TREE:", "STORE:", "PROVIDERS:", "KEYS(store):", "KEYS(vs .env):",
  "ENV(.env):", "ENV(sweep):", "FORWARDS:", "MODELS(staged):",
  "MODELS(host):", "CONTAINERS:", "STORE-PATH-REFS:", "STALE-COPIES:", "LISTING-COMPLETE",
];

const V = "fk".repeat(20);
const V2 = "fk".repeat(19) + "x";
const GH = "fk".repeat(10);
const GH2 = "fk".repeat(9) + "x";
const FIXTURE_NAMES = ["WIDGET_API_KEY", "GADGET_API_KEY", "DOODAD_API_KEY"];
const SPARE = "SPARE_API_KEY";

function fixtureRepo() {
  const repo = mkdtempSync(join(tmpdir(), "rclist-repo-"));
  mkdirSync(join(repo, "test", "e2e"), { recursive: true });
  copyFileSync(LIST, join(repo, "test", "e2e", "reconcile-listing.sh"));
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  return repo;
}

function fixtureHome(store) {
  const home = mkdtempSync(join(tmpdir(), "rclist-home-"));
  if (store) {
    const dir = join(home, ".sandcastle-secrets");
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, "providers.json"), JSON.stringify({
      version: 1,
      providers: Object.fromEntries([
        ...FIXTURE_NAMES.map((n, i) => [
          n.replace("_API_KEY", "").toLowerCase(),
          { upstream: `https://api${i}.fixture.invalid/v1`, port: 18434 + i, apiKeyEnv: n },
        ]),
        [SPARE.replace("_API_KEY", "").toLowerCase(), { upstream: "https://spare.fixture.invalid/v1", port: 18999, apiKeyEnv: SPARE }],
      ]),
    }));
    writeFileSync(join(dir, "provider-keys.env"), FIXTURE_NAMES.map((n) => `${n}=${store.shift() ?? V}`).join("\n") + "\n", { mode: 0o600 });
  }
  return home;
}

function modelProviders(modelsRefs, extraRef) {
  const providers = Object.fromEntries(FIXTURE_NAMES.map((n, i) => [
    n.replace("_API_KEY", "").toLowerCase(),
    { baseUrl: `https://api${i}.fixture.invalid/v1`, apiKey: modelsRefs ? `\${${n}}` : "no key required" },
  ]));
  if (extraRef) providers[extraRef.replace("_API_KEY", "").toLowerCase()] = { baseUrl: "https://x.fixture.invalid/v1", apiKey: `\${${extraRef}}` };
  return providers;
}

function stageRepo(repo, home, { envKeys, gh, ts = true, modelsRefs, forwards, stagedExtraRef, spareInEnv }) {
  const sc = join(repo, ".sandcastle");
  mkdirSync(sc, { recursive: true });
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  const lines = [];
  if (envKeys) {
    for (const [i, n] of FIXTURE_NAMES.entries()) lines.push(`${n}=${envKeys[i] ?? V}`);
    if (spareInEnv) lines.push(`${SPARE}=${V}`);
    if (stagedExtraRef) lines.push(`${stagedExtraRef}=${V}`);
  }
  if (gh !== undefined) lines.push(`GH_TOKEN=${gh}`, ...(ts ? [`TAILSCALE_AUTHKEY=${V}`] : []));
  writeFileSync(join(sc, ".env"), lines.join("\n") + "\n");
  writeFileSync(join(sc, "models.json"), JSON.stringify({ providers: modelProviders(modelsRefs, stagedExtraRef) }, null, 2) + "\n");
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: modelProviders(modelsRefs, null) }, null, 2) + "\n");
  if (forwards !== undefined) {
    writeFileSync(join(home, ".sandcastle-secrets", "forwards.env"), forwards + "\n", { mode: 0o600 });
  }
}

function manifest(root) {
  const r = spawnSync(
    "bash",
    [
      "-c",
      "cd \"$1\" || exit 9\nfind . -name .git -prune -o -type d -print0\nprintf '@@MANIFEST-DIRS-EOF@@\\0'\nfind . -name .git -prune -o -type f -print0",
      "manifest",
      root,
    ],
    { encoding: "utf8", maxBuffer: 1 << 26 },
  );
  assert.equal(r.status, 0, `manifest find over ${root} failed: ${r.stderr}`);
  const [dirsBlob = "", filesBlob = ""] = r.stdout.split("@@MANIFEST-DIRS-EOF@@\0");
  const dirs = dirsBlob.split("\0").filter((p) => p.length > 2).map((p) => p.slice(2));
  const files = filesBlob.split("\0").filter((p) => p.length > 2).map((p) => p.slice(2));
  const isDir = new Set(dirs);
  const kids = new Map();
  for (const p of [...dirs, ...files]) {
    const cut = p.lastIndexOf("/");
    const parent = cut === -1 ? "" : p.slice(0, cut);
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push({ name: p.slice(cut + 1), isDir: isDir.has(p) });
  }
  const out = [];
  const hashes = readAllFiles(root, files);
  const emit = (dirRel, outRel) => {
    const inner = dirRel === "" ? (n) => n : (n) => `${dirRel}/${n}`;
    for (const e of (kids.get(dirRel) ?? []).slice().sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = outRel === "." ? e.name : `${outRel}/${e.name}`;
      if (e.isDir) {
        out.push(`d ${rel}`);
        emit(inner(e.name), rel);
      } else {
        out.push(`f ${rel} ${createHash("sha256").update(hashes.get(inner(e.name))).digest("hex").slice(0, 16)}`);
      }
    }
  };
  emit("", ".");
  return out.join("\n");
}

function run(home, repo) {
  return spawnSync("bash", [join(repo, "test", "e2e", "reconcile-listing.sh")], {
    encoding: "utf8",
    cwd: repo,
    env: { ...process.env, HOME: home },
  });
}

function rehearsal(label, build, checks) {
  test(`fixture rehearsal: ${label}`, () => {
    const repo = fixtureRepo();
    const home = build.home();
    const opts = build.opts;
    stageRepo(repo, home, opts);
    const before = `${manifest(repo)}\n${manifest(home)}`;
    const r = run(home, repo);
    assert.equal(`${manifest(repo)}\n${manifest(home)}`, before, "the listing must not write, move, or delete anything in the fixture tree");
    assert.equal(r.status, 0, `must exit clean: ${r.stderr}`);
    checks(r.stdout);
    for (const secret of [V, V2, GH, GH2]) {
      assert.ok(!r.stdout.includes(secret), `value ${secret.slice(0, 4)}… must never appear in the output`);
    }
  });
}

function cleanup(...dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

test("the listing exists, is executable, parses as bash, and carries no comments", () => {
  assert.ok(statSync(LIST).mode & 0o111, "must be executable");
  const r = spawnSync("bash", ["-n", LIST], { encoding: "utf8" });
  assert.equal(r.status, 0, `bash -n must pass: ${r.stderr}`);
  const noC = spawnSync("node", [join(ROOT, "comment-gate", "src", "nocomments.mjs"), "check", LIST], { encoding: "utf8" });
  assert.equal(noC.status, 0, `nocomments gate must pass: ${noC.stdout}${noC.stderr}`);
});

test("the listing is paste-clean and fails soft: no -e/pipefail/ERR-trap abort paths, explicit cd degrade", () => {
  const s = listing();
  for (const banned of [" mv ", " rm ", " mkdir ", " cp ", " chmod ", " touch ", " tput ", "\\033", "\\x1b"]) {
    assert.ok(!s.includes(banned), `must not contain ${banned.trim()} — read-only, paste-clean output`);
  }
  assert.ok(!/\bset -e\b/.test(s), "no set -e — one surprise must cost one line, not the whole paste");
  assert.ok(!/pipefail/.test(s), "no pipefail — a no-match grep in a pipeline must not fail the line");
  assert.ok(!/trap /.test(s), "no ERR trap — nothing aborts the paste");
  assert.match(s, /script was moved/, "the repo-root degrade is explicit");
  for (const text of ["skipped (no repo root", "do not paste the raw file", "never paste docker inspect Env", "newer-than-.env:", "staged-newer-than-store:", "ABSENT-IN-BOTH", "unresolved-vs-store:"]) {
    assert.ok(s.includes(text), `fail-soft/degrade text must exist: ${text}`);
  }
  assert.match(s, /never re-run with bash -x/, "the header warns against xtrace — it would expand values");
});

test("the listing derives provider names and never hard-codes any key name", () => {
  const s = listing();
  assert.match(s, /refs_from_models\(\) \{/, "a models derivation helper exists");
  assert.match(s, /names_from_providers_json\(\) \{/, "a providers.json apiKeyEnv derivation helper exists");
  for (const n of [...FIXTURE_NAMES, SPARE, "GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]) {
    assert.ok(!s.includes(n), `must not hard-code ${n} — names are derived at runtime`);
  }
});

test("the listing prints every phase-1 label and a completion marker", () => {
  const s = listing();
  for (const l of LABELS) assert.ok(s.includes(l), `label ${l} must be printed`);
  assert.match(s, /LISTING-COMPLETE/);
});

test("every gh_value call is captured — the token value is never printed", () => {
  const s = listing();
  const calls = (s.match(/gh_value /g) || []).length;
  const captured = (s.match(/\$\(gh_value /g) || []).length;
  assert.equal(calls, captured, "gh_value only appears inside command substitutions");
});

rehearsal(
  "store + keyful .env (incl. a providers.json-only name) + matching forwards — the real partial-migration state",
  {
    home: () => fixtureHome([V, V, V]),
    opts: { envKeys: [V, V, V], gh: GH, modelsRefs: true, forwards: `GH_TOKEN=${GH}`, stagedExtraRef: null, spareInEnv: true },
  },
  (out) => {
    assert.match(out, /TREE: 0 tracked-dirty lines/);
    assert.match(out, /PROVIDERS: v1 /);
    assert.match(out, /spare:https:\/\/spare\.fixture\.invalid:18999->SPARE_API_KEY/);
    assert.match(out, /KEYS\(store\): WIDGET_API_KEY GADGET_API_KEY DOODAD_API_KEY\| mode 600 \| newer-than-\.env: (no|equal)/);
    assert.match(out, /KEYS\(vs \.env\): WIDGET_API_KEY:same GADGET_API_KEY:same DOODAD_API_KEY:same/);
    assert.match(out, /ENV\(\.env\): provider-keys DOODAD_API_KEY GADGET_API_KEY SPARE_API_KEY WIDGET_API_KEY\| GH_TOKEN: present \| TAILSCALE_AUTHKEY: retired — delete the line from \.env/);
    assert.match(out, /ENV\(sweep\): WIDGET_API_KEY GADGET_API_KEY DOODAD_API_KEY SPARE_API_KEY/);
    assert.match(out, /FORWARDS: exists GH_TOKEN\| mode 600 \| gh-token same/);
    assert.match(out, /MODELS\(staged\): dollar-refs 3 sentinels 0 \| unresolved: none \| staged-newer-than-store: (yes|equal|no)/);
    assert.match(out, /STORE-PATH-REFS: .*reconcile-listing\.sh/, "the repo grep names the script itself — the path-reference sweep works");
    assert.match(out, /LISTING-COMPLETE/);
  },
);

rehearsal(
  "migrated state — de-keyed .env reads as MISSING-FROM-ENV with sentinels staged",
  {
    home: () => fixtureHome([V, V, V]),
    opts: { envKeys: null, gh: GH, ts: false, modelsRefs: false },
  },
  (out) => {
    assert.match(out, /KEYS\(vs \.env\): WIDGET_API_KEY:MISSING-FROM-ENV GADGET_API_KEY:MISSING-FROM-ENV DOODAD_API_KEY:MISSING-FROM-ENV/);
    assert.match(out, /ENV\(\.env\): provider-keys none\| GH_TOKEN: present \| TAILSCALE_AUTHKEY: none \(retired\)/);
    assert.match(out, /MODELS\(staged\): dollar-refs 0 sentinels 3 \| unresolved: none/);
    assert.match(out, /LISTING-COMPLETE/);
  },
);

rehearsal(
  "legacy checkout — no store, nothing to compare, STORE: none",
  {
    home: () => fixtureHome(null),
    opts: { envKeys: [V, V, V], gh: GH, modelsRefs: true },
  },
  (out) => {
    assert.match(out, /STORE: none \(no store at .* — legacy checkout\)/);
    assert.match(out, /KEYS\(store\): none/);
    assert.match(out, /KEYS\(vs \.env\): \(nothing to compare/);
    assert.match(out, /PROVIDERS: none/);
    assert.match(out, /LISTING-COMPLETE/);
  },
);

rehearsal(
  "divergent values, stale copies, and an unresolved staged ref are named, never printed",
  {
    home: () => {
      const home = fixtureHome([V2, V, V]);
      appendFileSync(join(home, ".sandcastle-secrets", "provider-keys.env"), "STRAY\n");
      mkdirSync(join(home, ".sandcastle-secrets.stale"), { mode: 0o700 });
      return home;
    },
    opts: { envKeys: [V, V, V], gh: GH, modelsRefs: true, forwards: `GH_TOKEN=${GH2}`, stagedExtraRef: "UNKNOWN_API_KEY" },
  },
  (out) => {
    assert.match(out, /KEYS\(store\): WIDGET_API_KEY GADGET_API_KEY DOODAD_API_KEY STRAY\| mode 600/);
    assert.match(out, /KEYS\(vs \.env\): WIDGET_API_KEY:DIFFERS GADGET_API_KEY:same DOODAD_API_KEY:same STRAY:ABSENT-IN-BOTH/, "a store line without a value reads ABSENT-IN-BOTH, not UNREADABLE");
    assert.match(out, /FORWARDS: exists GH_TOKEN\| mode 600 \| gh-token DIFFERS from \.env/);
    assert.match(out, /MODELS\(staged\): dollar-refs 4 sentinels 0 \| unresolved: UNKNOWN_API_KEY/);
    assert.match(out, /STALE-COPIES: .*\.sandcastle-secrets\.stale/);
  },
);

rehearsal(
  ".env without a usable GH_TOKEN reads as MISSING",
  {
    home: () => fixtureHome([V, V, V]),
    opts: { envKeys: [V, V, V], gh: "", modelsRefs: true },
  },
  (out) => {
    assert.match(out, /GH_TOKEN: MISSING \| TAILSCALE_AUTHKEY: retired — delete the line from \.env/);
    assert.match(out, /LISTING-COMPLETE/);
  },
);

rehearsal(
  "world-readable provider-keys.env gets a custody warning, not a verdict change",
  {
    home: () => {
      const home = fixtureHome([V, V, V]);
      chmodSync(join(home, ".sandcastle-secrets", "provider-keys.env"), 0o644);
      return home;
    },
    opts: { envKeys: [V, V, V], gh: GH, modelsRefs: true, forwards: `GH_TOKEN=${GH}` },
  },
  (out) => {
    assert.match(out, /KEYS\(store\): WIDGET_API_KEY GADGET_API_KEY DOODAD_API_KEY\| mode 644/);
    assert.match(out, /not 0600/, "the custody warning must fire for a world-readable key file");
    assert.match(out, /KEYS\(vs \.env\): WIDGET_API_KEY:same GADGET_API_KEY:same DOODAD_API_KEY:same/, "verdicts unchanged — the warning supplements, not replaces");
  },
);

test("a non-git checkout still produces the full store-side listing (degrade, not abort)", () => {
  const repo = nonRepoDir("rclist-nogit-");
  mkdirSync(join(repo, "test", "e2e"), { recursive: true });
  copyFileSync(LIST, join(repo, "test", "e2e", "reconcile-listing.sh"));
  const home = fixtureHome([V, V, V]);
  stageRepo(repo, home, { envKeys: [V, V, V], gh: GH, modelsRefs: true });
  const before = `${manifest(repo)}\n${manifest(home)}`;
  const r = run(home, repo);
  assert.equal(`${manifest(repo)}\n${manifest(home)}`, before, "read-only even outside a git checkout");
  assert.equal(r.status, 0, `must exit clean: ${r.stderr}`);
  assert.match(r.stdout, /TREE: not a git checkout/, "the repo-relative degrade is named");
  assert.match(r.stdout, /STORE: provider-keys\.env providers\.json/, "store-side lines still hold");
  assert.match(r.stdout, /KEYS\(vs \.env\): WIDGET_API_KEY:same GADGET_API_KEY:same DOODAD_API_KEY:same/);
  assert.match(r.stdout, /LISTING-COMPLETE/);
  for (const secret of [V, GH]) assert.ok(!r.stdout.includes(secret), `value ${secret.slice(0, 4)}… must never appear`);
});

test("post-rehearsal cleanup removes every fixture", () => {
  for (const d of readdirSync(tmpdir()).filter((n) => n.startsWith("rclist-"))) {
    rmSync(join(tmpdir(), d), { recursive: true, force: true });
  }
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith("rclist-")).length, 0);
});
