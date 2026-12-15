import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { readAllFiles } from "../harness/lib/readall.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const LIST = join(ROOT, "test", "e2e", "reconcile-listing.sh");
export const listing = () => readFileSync(LIST, "utf8");
export const LABELS = [
  "TREE:", "STORE:", "PROVIDERS:", "KEYS(store):", "KEYS(vs .env):",
  "ENV(.env):", "ENV(sweep):", "FORWARDS:", "MODELS(staged):",
  "MODELS(host):", "CONTAINERS:", "STORE-PATH-REFS:", "STALE-COPIES:", "LISTING-COMPLETE",
];

export const V = "fk".repeat(20);
export const V2 = "fk".repeat(19) + "x";
export const GH = "fk".repeat(10);
export const GH2 = "fk".repeat(9) + "x";
export const FIXTURE_NAMES = ["WIDGET_API_KEY", "GADGET_API_KEY", "DOODAD_API_KEY"];
export const SPARE = "SPARE_API_KEY";

export function listingRepo() {
  const repo = mkdtempSync(join(tmpdir(), "rclist-repo-"));
  mkdirSync(join(repo, "test", "e2e"), { recursive: true });
  copyFileSync(LIST, join(repo, "test", "e2e", "reconcile-listing.sh"));
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  return repo;
}

export function fixtureHome(store) {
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

export function modelProviders(modelsRefs, extraRef) {
  const providers = Object.fromEntries(FIXTURE_NAMES.map((n, i) => [
    n.replace("_API_KEY", "").toLowerCase(),
    { baseUrl: `https://api${i}.fixture.invalid/v1`, apiKey: modelsRefs ? `\${${n}}` : "no key required" },
  ]));
  if (extraRef) providers[extraRef.replace("_API_KEY", "").toLowerCase()] = { baseUrl: "https://x.fixture.invalid/v1", apiKey: `\${${extraRef}}` };
  return providers;
}

export function stageRepo(repo, home, { envKeys, gh, ts = true, modelsRefs, forwards, stagedExtraRef, spareInEnv }) {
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

export function listingManifest(root) {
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

export function runListing(home, repo) {
  return spawnSync("bash", [join(repo, "test", "e2e", "reconcile-listing.sh")], {
    encoding: "utf8",
    cwd: repo,
    env: { ...process.env, HOME: home },
  });
}
