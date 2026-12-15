import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const RUNNER = join(ROOT, ".github", "scripts", "domains.mjs");
export const MANIFEST = join(ROOT, "domains.json");
export const DOC = join(ROOT, "docs", "architecture", "gates.md");
export const PKG = join(ROOT, "package.json");
export const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");

export const manifest = () => {
  assert(existsSync(MANIFEST), `manifest() read the domain manifest at ${JSON.stringify(MANIFEST)}, and every fixture in the suite is built from it — a missing read throws inside the fixture builder, which reports a planning failure rather than a missing manifest`);
  const map = JSON.parse(readFileSync(MANIFEST, "utf8"));
  assert(Array.isArray(map.domains), `manifest() read ${JSON.stringify(map.domains)} as the domains of ${JSON.stringify(MANIFEST)}, and the fixture builder and the root-glob collector both walk that list — anything else throws in the middle of building a plan that names no domain`);
  return map;
};
export const doc = () => {
  assert(existsSync(DOC), `doc() read the gate inventory at ${JSON.stringify(DOC)}, and the assertions match gate rows against that text — a missing read throws where the assertion meant to report a gate that is not documented`);
  const text = readFileSync(DOC, "utf8");
  assert(text.length > 0, `doc() read ${JSON.stringify(text.length)} bytes of ${JSON.stringify(DOC)}, and the assertions look for gate rows in that text — an empty read satisfies every "names this gate" assertion on nothing at all`);
  return text;
};

export function domainMapGit(args, cwd = ROOT) {
  assert(Array.isArray(args), `git ran ${JSON.stringify(args)} in ${JSON.stringify(cwd)}, and each element becomes one argument of that command — anything else is passed to the process as its own text and the fixture tree is left in the state the call meant to avoid`);
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  assert(typeof r.stdout === "string", `git ${args.join(" ")} answered ${JSON.stringify(r.stdout)}, and callers split that answer into lines — anything else throws where the caller meant to read what git listed`);
  return r.stdout;
}

export const tracked = () => {
  const files = domainMapGit(["ls-files"]).split("\n").filter(Boolean);
  assert(files.length > 0, `tracked() listed ${JSON.stringify(files.length)} file(s) from git ls-files, and the fixture assertions ask whether a path is among them — an empty list answers no for every path, including the ones the assertions expect to find`);
  assert(files.every((f) => f.startsWith("/") === false), `tracked() listed ${JSON.stringify(files.length)} path(s) from git ls-files, and callers join each one onto the tree root — an absolute entry escapes that root and the fixture reads a file outside the tree under test`);
  return files;
};

export function sitsUnder(prefix, path) {
  assert(typeof prefix === "string", `sitsUnder asked whether ${JSON.stringify(path)} sits under ${JSON.stringify(prefix)}, and it appends a separator to that value before comparing — anything else compares against a value no path can start with and the file is reported outside the domain`);
  assert(typeof path === "string", `sitsUnder asked whether ${JSON.stringify(path)} sits under a domain prefix, and it compares that value against the prefix and its directory — anything else matches nothing and a file the domain owns is reported as unowned`);
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

export function backtickedIn(text, pattern) {
  assert(typeof text === "string", `backtickedIn looked for ${JSON.stringify(pattern)} inside backticks in ${JSON.stringify(text)}, and it scans that text with a generated pattern — anything else throws before a single match is read`);
  assert(pattern?.length > 0, `backtickedIn looked for an empty pattern inside backticks in ${JSON.stringify(text.length)} characters, and an empty pattern matches only two adjacent backticks — the reader then believes a document cites no name at all`);
  return [...text.matchAll(new RegExp(`\`(${pattern})\``, "g"))].map((m) => m[1]);
}

export function globToRegExp(glob) {
  assert(typeof glob === "string", `globToRegExp compiled ${JSON.stringify(glob)} into the matcher a root suite sweeps with, and it matches that value against the glob shape before compiling — anything else throws where the assertion meant to name a malformed glob`);
  const m = glob.match(/^(.*?)\/(\*\*\/)?\*\.test\.mjs$/);
  assert.ok(m, `${glob} is not a <dir>/**/*.test.mjs glob`);
  const re = new RegExp(`^${m[1].replaceAll(".", "\\.")}/${m[2] ? "(?:[^/]+/)*" : ""}[^/]+\\.test\\.mjs$`);
  assert(re.test(`${m[1]}/shallow.test.mjs`), `globToRegExp compiled ${JSON.stringify(glob)} to ${String(re)}, and it does not match the shallowest file under the directory the glob names — a pattern that rejects its own directory reports every file of that suite as outside the sweep`);
  return re;
}

export const rootGlobs = () => {
  const globs = manifest().domains.flatMap((d) => d.suite.flatMap((s) => s.rootGlobs ?? []));
  assert(globs.length > 0, `rootGlobs() collected ${JSON.stringify(globs.length)} root glob(s) out of ${JSON.stringify(MANIFEST)}, and sweptByRootSuite decides from them which files a root suite runs — an empty list sends every file past the sweep and a domain runs files that belong to another`);
  assert(globs.every((g) => g.endsWith(".test.mjs")), `rootGlobs() collected ${JSON.stringify(globs.length)} root glob(s), and each one is compiled by globToRegExp, which accepts only a directory glob over a .test.mjs file — a differently named glob throws inside the sweep rather than reporting a manifest that will not compile`);
  return globs;
};

export function sweptByRootSuite(file) {
  assert(typeof file === "string", `sweptByRootSuite asked whether ${JSON.stringify(file)} belongs to a root suite, and every compiled glob tests that value — anything else is compared as its own text and the file is reported outside the sweep`);
  assert(file.length > 0, `sweptByRootSuite asked whether ${JSON.stringify(file)} belongs to a root suite, and a glob is anchored at the directory it names — an empty path matches nothing and the assertion reports a file no suite runs when a suite does`);
  return rootGlobs().some((glob) => globToRegExp(glob).test(file));
}

export function contractPaths(domain) {
  assert(domain !== null && typeof domain === "object", `contractPaths read the contracts of ${JSON.stringify(domain)}, and it walks that domain's contract list — anything else throws where the assertion meant to report a domain the manifest describes badly`);
  const paths = (domain.contracts || []).map((c) => c.path);
  assert(paths.every((p) => typeof p === "string"), `contractPaths read ${JSON.stringify(paths.length)} contract path(s) out of a domain manifest entry, and each one is opened as a document — a path that is not text is read as the tree root and the assertion checks the wrong file`);
  return paths;
}

export const fixtureMap = () => {
  const map = manifest();
  const noop = { command: "node -e \"process.exit(0)\"", tap: false, bite: false, rootGlobs: [] };
  const fixed = {
    ...map,
    domains: map.domains.map((domain) => ({ ...domain, suite: [{ ...noop }], requires: [] })),
    contractSuites: [{ path: "test/contract-pin.test.mjs", because: "a fixture contract pin that must always run" }],
  };
  assert(Array.isArray(fixed.domains), `fixtureMap() built ${JSON.stringify(fixed.domains)} as the domains of the fixture manifest, and the planner walks that list to decide what to run — anything else throws before a single domain is planned`);
  assert(fixed.domains.every((d) => d.requires.length === 0), `fixtureMap() emptied the requirements of every one of its ${JSON.stringify(fixed.domains.length)} domain(s), and the planner pulls a required domain into the run — a leftover requirement drags the real tree's suites into a fixture that has none of their files`);
  return fixed;
};

export function tempRepo({ manifestText = JSON.stringify(fixtureMap(), null, 2) } = {}) {
  assert(typeof manifestText === "string", `tempRepo seeded its fixture tree with ${JSON.stringify(manifestText)} as the domain manifest, and the planner reads that file from the tree root — anything else is written as its own text and the plan the test reads back is a parse error`);
  const dir = mkdtempSync(join(tmpdir(), "domainmap-"));
  const run = (args) => {
    assert(Array.isArray(args), `the fixture ran git with ${JSON.stringify(args)} inside ${JSON.stringify(dir)}, and every element becomes one argument of that command — anything else reaches the process as its own text and the fixture tree is committed in the state the call meant to avoid`);
    assert(args.every((a) => typeof a === "string"), `the fixture ran git with ${JSON.stringify(args.length)} argument(s) inside ${JSON.stringify(dir)}, and each is passed through as written — an argument that is not text is committed under a name no later assertion can address`);
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} in fixture: ${r.stderr}`);
  };
  writeFileSync(join(dir, "domains.json"), manifestText);
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "test", "contract-pin.test.mjs"), "import { test } from 'node:test';\ntest('pin', () => {});\n");
  run(["init", "-q", "-b", "main"]);
  run(["add", "-A"]);
  run(["commit", "-q", "-m", "base"]);
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  assert(/^[0-9a-f]{7,64}$/.test(base), `tempRepo committed the fixture tree and git answered ${JSON.stringify(base)} as its head, and every planning assertion diffs against that commit — a value that is not a revision id plans against nothing and the run looks like a tree with no changes`);
  return { dir, base, commit: (path, content = "x\n") => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
    run(["add", "-A"]);
    run(["commit", "-q", "-m", `touch ${path}`]);
  }, remove: (path) => {
    assert(typeof path === "string" && path.length > 0, `remove deleted ${JSON.stringify(path)} inside ${JSON.stringify(dir)}, and an empty path asks git to remove the tree's own root instead of the one file the fixture meant to take away`);
    assert(existsSync(join(dir, path)), `remove deleted ${JSON.stringify(path)} inside ${JSON.stringify(dir)}, and a path the fixture never wrote commits a deletion of nothing and leaves the plan diffing a tree that never held the file`);
    rmSync(join(dir, path));
    run(["add", "-A"]);
    run(["commit", "-q", "-m", `remove ${path}`]);
  } };
}

export function runPlanner(dir, args = []) {
  assert(dir?.length > 0, `runPlanner ran the planner inside ${JSON.stringify(dir)}, and it passes that directory as the tree to plan — an empty value plans the harness working directory, a tree whose domains are not the fixture's`);
  assert(Array.isArray(args), `runPlanner passed ${JSON.stringify(args)} through to the planner's command line, and each element becomes one argument there — anything else reaches the planner as its own text and the run reports an argument error rather than the plan under test`);
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--root", dir, "--base", "HEAD~1", "--json", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

export function fallback(dir, args = []) {
  assert(dir?.length > 0, `fallback ran the planner's every-domain path inside ${JSON.stringify(dir)}, and it passes that directory as the tree to plan — an empty value plans the harness working directory and reads a real tree's domains as the fixture's`);
  assert(Array.isArray(args), `fallback passed ${JSON.stringify(args)} through to the planner's command line, and each element becomes one argument there — anything else reaches the planner as its own text and the run reports an argument error rather than the fallback it is measuring`);
  const r = spawnSync(process.execPath, [RUNNER, "plan", "--fallback-all", "--root", dir, "--base", "HEAD~1", ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export function names(json) {
  assert(Array.isArray(json?.selected), `names read ${JSON.stringify(json?.selected)} as the domains the planner selected, and it maps that list to the names the assertions compare — anything else throws where the assertion meant to report a plan that selected nothing`);
  const list = json.selected.map((entry) => entry.name).sort();
  assert(list.every((n) => typeof n === "string"), `names read ${JSON.stringify(list.length)} selected name(s) out of a planner answer, and the assertions compare that list against the domains the change should have pulled in — an entry that is not text never compares equal and the assertion fails on a name the planner did run`);
  return list;
}
