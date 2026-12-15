/**
 * Seam: .github/scripts/zanitysem.mjs — the commit-time semantic pass, the one model layer that
 * runs on every commit. It embeds only the files the commit stages, keeps zanity's own exclude
 * list out of the argv, points the vector store outside the snapshot it is thrown away with, and
 * reports: an unavailable server, a dead run or a timeout is a loud SKIP and exit 0, because a
 * model layer never refuses a commit.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checked, excluded, semanticRun, stagedPaths } from "../zanitysem.mjs";

const SCRIPT = join(import.meta.dirname, "..", "zanitysem.mjs");
const ON = '[semantic]\nurl = "http://127.0.0.1:8080"\nmodel = "google/embeddinggemma-2"\n';

const git = (dir, words) => {
  const r = spawnSync("git", words, { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${words.join(" ")} failed: ${r.stderr}`);
};

const write = (path, body) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};

function repo(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "zanitysem-"));
  const dir = join(root, "repo");
  mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  for (const [path, body] of Object.entries(files)) write(join(dir, path), body);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "--allow-empty", "-m", "base"]);
  return { root, dir, snap: join(root, "snap") };
}

const drop = ({ dir }, name) => rmSync(join(dir, name), { force: true });

function scene(tree, { staged = [], toml = ON, removed = [] } = {}) {
  for (const name of removed) drop(tree, name);
  for (const name of staged) write(join(tree.dir, name), `${name}\n`);
  git(tree.dir, ["add", "-A"]);
  mkdirSync(tree.snap, { recursive: true });
  write(join(tree.snap, "zanity.toml"), toml);
  for (const name of staged) write(join(tree.snap, name), readFileSync(join(tree.dir, name), "utf8"));
  return tree;
}

function stub(tree, name, exit = 0, out = "") {
  const bin = join(tree.dir, name);
  write(
    bin,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" > "${bin}.argv"\nprintf '%s\\t%s\\n' "$PWD" "\${ZANITY_STORE:-}" > "${bin}.env"\nprintf '%s\\n' ${JSON.stringify(out)}\nexit ${exit}\n`,
  );
  chmodSync(bin, 0o755);
  return bin;
}

function pass(tree, bin) {
  const r = spawnSync(process.execPath, [SCRIPT, "--snapshot", tree.snap, "--zanity", bin], { cwd: tree.dir, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, called: existsSync(`${bin}.argv`) };
}

const argv = (bin) => readFileSync(`${bin}.argv`, "utf8").trim();
const held = (tree, fn) => {
  try {
    fn(tree);
  } finally {
    rmSync(tree.root, { recursive: true, force: true });
  }
};

test("the pass embeds the files this commit stages, and nothing this commit deletes", () => held(repo({ "c.mjs": "export const c = 1;\n" }), (tree) => {
  const bin = stub(tree, "stub");
  const r = pass(scene(tree, { staged: ["a.mjs", "b.mjs"] }), bin);
  assert.equal(r.status, 0, `a clean run exits 0: ${r.out}`);
  assert.match(r.out, /zanity-sem: ran --production --semantic over the 2 staged file\(s\)/);
  assert.match(argv(bin), /--production --semantic --fail-on error/, `the commit form is the production rule set over the semantic layer: ${argv(bin)}`);
  assert.match(argv(bin), /a\.mjs/);
  assert.match(argv(bin), /b\.mjs/);
  assert.doesNotMatch(argv(bin), /c\.mjs/, `the commit deleted it, so the pass must not embed it: ${argv(bin)}`);
}));

test("the store is absolute and lives outside the snapshot, so the cache survives the commit", () => held(repo(), (tree) => {
  const bin = stub(tree, "stub");
  const r = pass(scene(tree, { staged: ["new.mjs"] }), bin);
  assert.equal(r.status, 0, r.out);
  const [cwd, store] = readFileSync(`${bin}.env`, "utf8").trim().split("\t");
  assert.ok(store.startsWith("/"), `the store must be absolute or the snapshot resolves it away: ${store}`);
  assert.ok(!store.startsWith(tree.snap), `a store inside ${tree.snap} is thrown away with it: ${store}`);
  assert.equal(cwd, tree.snap, `the pass judges the index, so zanity runs in the snapshot: ${cwd}`);
  assert.match(store, /tmp\/zanity\/store\.db$/, `the store is the tree's own: ${store}`);
}));

test("a file zanity.toml excludes never reaches the argv, because an explicit path bypasses exclude", () => held(repo(), (tree) => {
  const bin = stub(tree, "stub");
  const r = pass(scene(tree, { staged: ["bin/init-repo.sh", "keep.mjs"], toml: `${ON}\nexclude = ["bin/init-repo.sh"]\n` }), bin);
  assert.equal(r.status, 0, r.out);
  assert.match(argv(bin), /keep\.mjs/);
  assert.doesNotMatch(argv(bin), /init-repo\.sh/, `an excluded file passed by name is checked anyway: ${argv(bin)}`);
}));

test("a commit that stages nothing left to check skips, and never starts a whole-tree run", () => held(repo({ "gone.mjs": "export const gone = 1;\n" }), (tree) => {
  const bin = stub(tree, "stub");
  const r = pass(scene(tree, { removed: ["gone.mjs"] }), bin);
  assert.equal(r.status, 0, `a skip is never a refusal: ${r.out}`);
  assert.match(r.out, /zanity-sem: SKIP — this commit stages no file the semantic layer checks/);
  assert.equal(r.called, false, "zanity must not run at all, or a deletion-only commit pays for the whole tree");
}));

test("a tree with no [semantic] url skips and names the section, because that layer never probes", () => held(repo(), (tree) => {
  const bin = stub(tree, "stub");
  const r = pass(scene(tree, { staged: ["new.mjs"], toml: '[infer]\nurl = "http://127.0.0.1:8009"\n' }), bin);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /zanity-sem: SKIP — no \[semantic\] url in zanity\.toml/);
  assert.equal(r.called, false);
}));

test("an embeddings server that does not answer is a loud SKIP and exit 0, never a blocked commit", () => held(repo(), (tree) => {
  const bin = stub(tree, "stub", 74, "could not embed 2 texts: ConnectionFailed");
  const r = pass(scene(tree, { staged: ["new.mjs"] }), bin);
  assert.equal(r.status, 0, `exit 74 is the server's absence, not the commit's fault: ${r.out}`);
  assert.match(r.out, /zanity-sem: SKIP — the semantic server did not answer/);
  assert.match(r.out, /ConnectionFailed/, "the server's own reason is printed, so the committer can act on it");
}));

test("findings are reported and the commit still goes, and a run that could not start says so", () => held(repo(), (tree) => {
  const said = stub(tree, "reported", 1, "near-synonym [warning] new.mjs:1");
  const broken = stub(tree, "broken", 2, "zanity.toml:3 is not an [semantic] setting");
  const first = pass(scene(tree, { staged: ["new.mjs"] }), said);
  assert.equal(first.status, 0, `the layer reports and never refuses: ${first.out}`);
  assert.match(first.out, /near-synonym/);
  assert.match(first.out, /zanity-sem: reported over the 1 staged file\(s\)/);
  const second = pass(tree, broken);
  assert.equal(second.status, 0, `the layer reports and never refuses: ${second.out}`);
  assert.match(second.out, /SKIP — zanity exited 2/, "a configuration error is named, not folded into a clean run");
}));

test("a missing snapshot or a missing binary skips loudly rather than blocking the commit", () => held(repo(), (tree) => {
  const r = pass({ ...tree, snap: join(tree.root, "no-such-snapshot") }, join(tree.dir, "no-such-zanity"));
  assert.equal(r.status, 0, `a model layer never refuses a commit: ${r.out}`);
  assert.match(r.out, /zanity-sem: SKIP —/);
}));

test("the first commit has no HEAD, and zanity's own exclude list is read and honoured", () => held(repo(), (tree) => {
  const fresh = join(tree.root, "fresh");
  mkdirSync(fresh);
  git(fresh, ["init", "-q", "-b", "main"]);
  write(join(fresh, "a.mjs"), "export const a = 1;\n");
  git(fresh, ["add", "-A"]);
  assert.deepEqual(stagedPaths(fresh), ["a.mjs"], "a repository with no commit stages against the empty tree");
  const list = excluded(scene(tree, { toml: 'exclude = ["bin/init-repo.sh", "tests/**"]\n' }).snap);
  assert.deepEqual(list, ["bin/init-repo.sh", "tests/**"]);
  assert.equal(checked("tests/e2e/smoke.sh", list), false);
  assert.equal(checked("bin/lib/afk.sh", list), true);
}));

test("a run bounded to one second over a server that never answers skips instead of hanging the commit", () => held(repo(), (tree) => {
  const bin = stub(tree, "sleepy");
  writeFileSync(bin, "#!/usr/bin/env bash\nsleep 30\n");
  mkdirSync(tree.snap, { recursive: true });
  const rc = semanticRun({ zanity: bin, snapshot: tree.snap, store: join(tree.root, "store.db"), files: ["a.mjs"], secs: 1 });
  assert.equal(rc, 0, "a hang is a skip, never a refusal");
}));