import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nonRepoDir } from "../harness/lib/nonrepodir.mjs";
import {
  FIXTURE_NAMES,
  GH,
  GH2,
  LIST,
  SPARE,
  V,
  V2,
  fixtureHome,
  listingRepo,
  listingManifest,
  runListing,
  stageRepo,
} from "./reconcilelisting-fixture.mjs";

function rehearsal(label, build, checks) {
  test(`fixture rehearsal: ${label}`, () => {
    const repo = listingRepo();
    const home = build.home();
    const opts = build.opts;
    stageRepo(repo, home, opts);
    const before = `${listingManifest(repo)}\n${listingManifest(home)}`;
    const r = runListing(home, repo);
    assert.equal(`${listingManifest(repo)}\n${listingManifest(home)}`, before, "the listing must not write, move, or delete anything in the fixture tree");
    assert.equal(r.status, 0, `must exit clean: ${r.stderr}`);
    checks(r.stdout);
    for (const secret of [V, V2, GH, GH2]) {
      assert.ok(!r.stdout.includes(secret), `value ${secret.slice(0, 4)}… must never appear in the output`);
    }
  });
}

function cleanup(dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}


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
  const before = `${listingManifest(repo)}\n${listingManifest(home)}`;
  const r = runListing(home, repo);
  assert.equal(`${listingManifest(repo)}\n${listingManifest(home)}`, before, "read-only even outside a git checkout");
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
