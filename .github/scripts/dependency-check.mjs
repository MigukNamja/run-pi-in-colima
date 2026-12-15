#!/usr/bin/env node
/**
 * Seam: the dependency freshness check (#1445, part of #1449) — one checker over
 * one manifest, where `npm outdated --json` cannot stand in: it answers whether
 * the lock lags the range it declares, and a caret on a 0.x range allows
 * nothing, so a checker built on it calls a healthy tree healthy while
 * @ai-hero/sandcastle sits seven minors behind. The rows are the pins this repo
 * already carries — `vito/cezar/lib/tools.list` for the image tools (one row per
 * tool that carries a pin), the root manifest with its lockfile for every npm
 * dependency (one row per top-level dependency, the pin the lock resolved, the
 * transitive tree following the lock). Each row names the one read that can
 * judge it: a GitHub release, a fork branch tip, `npm view`, or `unchecked` with
 * a reason. `gh` for every GitHub read — it is authenticated and reaches GitHub,
 * where raw curl to the same host 403s — and a version read is a GET, the one
 * shape the credential proxy's npm route allows.
 *
 * Three states, never two. Current or stale come from a positive read. Declared
 * uncheckable is reported every run and exits 0: the lesson of #1403 is that a
 * source unreachable by design turns "unreadable means failure" into a nightly
 * red that trains everyone to ignore the checker. Unexpectedly unreadable — a
 * 403, an empty or malformed payload, a proxy refusal on a row expected to be
 * readable — exits 1. Every row is judged before the exit is decided, so one bad
 * row never suppresses the rest.
 *
 * Filing is one ticket per dependency, keyed on its name and never its version:
 * zanity shipped ten releases in six hours and a version-keyed marker would open
 * ten tickets. The body carries the version and is rewritten when a newer one is
 * read; a release inside the soak window is not proposed; a standing ticket
 * closes only on a positive read that the pin is current, never on the
 * dependency's absence from a read that failed. The soak window is applied only
 * to a row a read put behind, so a pin that IS current still closes its ticket.
 * When the standing tickets cannot be read at all, nothing is written and the
 * run exits 1: filing blind is how one outage becomes one duplicate ticket per
 * dependency per night.
 *
 * Interface:
 *   node .github/scripts/dependency-check.mjs [--dry-run] [--root DIR]
 *     [--repo OWNER/REPO] [--gh BIN] [--npm BIN] [--soak-hours N]
 *   0 — every row judged: current, stale (filed, updated or kept), held inside
 *       the soak window, or declared uncheckable
 *   1 — a row expected to be readable could not be read, the standing tickets
 *       could not be read, or a tracker write failed. A stale row is a finding,
 *       never a failure.
 *   2 — usage
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { json, runProgram } from "./dependency-io.mjs";
import { allows, compareVersions, parseVersion } from "./semver.mjs";
import { openTracker, standingTickets, syncTicket } from "./dependency-tickets.mjs";

const TOOL_FIELDS = 10;
const TOOLS_LIST = "vito/cezar/lib/tools.list";
const NPM_LOCK = "package-lock.json";
const DEFAULTS = { dryRun: false, root: null, repo: null, gh: "gh", npm: "npm", soakHours: 24, nowMs: null };
const UNCHECKED_REASONS = { repowise: "its pin is a PyPI version and PyPI is unreachable from the sandbox by design (#1403)" };
const UNCHECKED_FALLBACK = "a custom row whose pin lives outside the manifest, so no read here can judge it";

const FLAGS = {
  "--dry-run": (opts) => { opts.dryRun = true; },
  "--repo": (opts, argv, i) => { opts.repo = argv[++i] || null; return i; },
  "--root": (opts, argv, i) => { opts.root = argv[++i] || null; return i; },
  "--gh": (opts, argv, i) => { opts.gh = argv[++i] || "gh"; return i; },
  "--npm": (opts, argv, i) => { opts.npm = argv[++i] || "npm"; return i; },
  "--now": (opts, argv, i) => {
    opts.nowMs = Number(argv[++i]);
    if (!Number.isFinite(opts.nowMs) || opts.nowMs <= 0) return false;
    return i;
  },
  "--soak-hours": (opts, argv, i) => {
    opts.soakHours = Number(argv[++i]);
    if (!Number.isFinite(opts.soakHours) || opts.soakHours < 0) return false;
    return i;
  },
};
const VALUELESS = new Set(["--dry-run"]);

export function parseDependencyCheckArgs(argv) {
  assert(Array.isArray(argv), `parseDependencyCheckArgs reads ${typeof argv} for its arguments, and its only caller hands it process.argv.slice(2), which is always an array`);
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = FLAGS[a];
    if (!flag) { console.error(`dependency-check: unknown argument ${a}`); return null; }
    if (!VALUELESS.has(a) && (!argv[i + 1] || argv[i + 1].startsWith("--"))) { console.error(`dependency-check: ${a} needs a value`); return null; }
    const next = flag(opts, argv, i);
    if (next === false) { console.error(`dependency-check: bad value for ${a}`); return null; }
    if (typeof next === "number") i = next;
  }
  assert(Number.isFinite(opts.soakHours), `parseDependencyCheckArgs returns the soak window ${JSON.stringify(opts.soakHours)} and judgeAll scales it into milliseconds; a window that is not a finite number would hold every stale row forever`);
  opts.nowMs ??= Date.now();
  return opts;
}

function toolRow(f) {
  assert(Array.isArray(f), `toolRow reads the ${TOOL_FIELDS}-field tools.list row ${JSON.stringify(f)}; a row that is not a field list would name no tool at all`);
  assert(typeof f[0] === "string" && f[0] !== "", `toolRow keys the row it returns on its name ${JSON.stringify(f[0])}, which is what the standing ticket is filed under; an unnamed row files a ticket under nothing`);
  const [name, kind, version, , repo] = f;
  if (kind === "release" || kind === "binary") {
    if (repo === "-") throw new Error(`the ${name} row carries no release repo`);
    return { name, kind: "gh-release", pin: version, repo, pinPath: TOOLS_LIST };
  }
  if (kind === "custom") return { name, kind: "unchecked", reason: UNCHECKED_REASONS[name] ?? UNCHECKED_FALLBACK };
  if (kind === "apt") return null;
  return { name, kind: "unchecked", reason: `${kind} row — its pin is ${version}, which no read here can judge` };
}

function toolRows(text) {
  assert(typeof text === "string", `toolRows reads ${typeof text} where the ${TOOLS_LIST} file is text, and every row below is split out of that text`);
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const f = line.split("|");
    if (f.length !== TOOL_FIELDS) throw new Error(`a tools.list row has ${f.length} fields, want ${TOOL_FIELDS}`);
    const row = toolRow(f);
    if (row) rows.push(row);
  }
  assert(rows.every((row) => typeof row.name === "string" && row.name !== ""), `toolRows returned ${rows.length} row(s) and judgeAll files every one of them under row.name; an unnamed row would file its ticket under nothing`);
  return rows;
}

function npmRows(pkg, lock) {
  assert(pkg !== null && typeof pkg === "object", `npmRows reads the declared ranges out of ${JSON.stringify(pkg)}, the root manifest; a manifest that is not an object would report no npm rows at all`);
  const declared = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const rows = Object.entries(declared).map(([name, range]) => {
    const pin = lock?.packages?.[`node_modules/${name}`]?.version ?? "";
    return pin
      ? { name, kind: "npm-latest", pin, constraint: String(range), pinPath: NPM_LOCK }
      : { name, kind: "unchecked", reason: "package-lock.json carries no entry for it" };
  });
  assert(rows.every((row) => typeof row.name === "string" && row.name !== ""), `npmRows returned ${rows.length} row(s) and judgeAll files each under row.name; an unnamed row would file its ticket under nothing`);
  return rows;
}

export function manifest({ root }) {
  assert(typeof root === "string" && root !== "", `manifest reads ${TOOLS_LIST}, package.json and ${NPM_LOCK} under ${JSON.stringify(root)}, the tree git reported or --root named`);
  const read = (p) => {
    assert(typeof p === "string" && p !== "", `manifest reads ${JSON.stringify(p)} relative to its root; an empty path would read the directory itself and fail as a manifest it cannot parse`);
    const parsed = JSON.parse(readFileSync(join(root, p), "utf8"));
    assert(parsed !== null && typeof parsed === "object", `${p} parsed to ${JSON.stringify(parsed)}, and both manifests are objects — a bare value here would leave the dependency rows with nothing to read`);
    return parsed;
  };
  const rows = [...toolRows(readFileSync(join(root, TOOLS_LIST), "utf8")), ...npmRows(read("package.json"), read(NPM_LOCK))];
  assert(rows.every((row) => typeof row.kind === "string" && row.kind !== ""), `manifest returned ${rows.length} row(s) and readLatest picks its read from row.kind; a row without a kind would be read as a release of nothing`);
  return rows;
}

export function withNpmCache(env, body) {
  assert(env !== null && typeof env === "object", `withNpmCache runs the read with ${typeof env} as its environment; a child that inherits a non-environment would run without the cache this made`);
  assert(typeof body === "function", `withNpmCache makes a temporary npm cache and hands it to ${typeof body}; anything it cannot call would leave the cache behind a run that never used it`);
  if (env.npm_config_cache) return body({ ...env });
  const cache = mkdtempSync(join(tmpdir(), "dependency-check-npm-cache-"));
  try {
    return body({ ...env, npm_config_cache: cache });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function readNpm(opts, row, root, env) {
  assert(typeof opts?.npm === "string" && opts.npm !== "", `readNpm asks ${JSON.stringify(opts?.npm)} for the latest version of ${JSON.stringify(row?.name)}, and an empty program name would report the read as failed rather than the tool as missing`);
  assert(typeof row?.name === "string" && row.name !== "", `readNpm reads the npm row named ${JSON.stringify(row?.name)}; an unnamed row would ask the registry for nothing and report every package as unreadable`);
  const listing = runProgram(opts, { bin: opts.npm, args: ["view", row.name, "version"] }, root, env);
  if (!listing.ok) return listing;
  const version = listing.out.trim();
  return parseVersion(version) ? { ok: true, version } : { ok: false, why: version ? `the answer is not a version: ${version.split("\n")[0]}` : "the answer was empty" };
}

function committerDate(payload) {
  assert(typeof payload === "object" && payload !== null, `committerDate reads the stamp out of the commit payload ${JSON.stringify(payload)}, and anything else has no stamp to read`);
  const commit = payload.commit;
  const committer = typeof commit === "object" && commit !== null ? commit.committer : null;
  const date = typeof committer === "object" && committer !== null ? committer.date : "";
  assert(date === "" || typeof date === "string", `committerDate hands back ${JSON.stringify(date)} where readBranchPayload reports the tip's date, and a payload whose committer carries a non-string date would print that value as the date of the tip`);
  return typeof date === "string" ? date : "";
}

function readBranchPayload(read) {
  assert(read !== null && typeof read === "object", `readBranchPayload turns the commit result ${JSON.stringify(read)} into a version; a read that is not a result object has no payload to take a tip from`);
  assert(typeof read.payload === "object", `readBranchPayload takes the branch tip out of the payload ${JSON.stringify(read.payload)}; a payload that is not an object would report a tip the row's pin never had`);
  const payload = read.payload;
  if (!payload.sha) return { ok: false, why: "the commit payload carries no sha" };
  return { ok: true, version: payload.sha.slice(0, 12), sha: payload.sha, at: committerDate(payload) };
}

export function readLatest(opts, row, root, env = process.env) {
  assert(typeof row?.kind === "string" && row.kind !== "", `readLatest picks its read from the row kind ${JSON.stringify(row?.kind)} — an npm view, a branch tip or a release — and a row without one would be read as a release of nothing`);
  assert(typeof opts?.gh === "string" && opts.gh !== "", `readLatest asks ${JSON.stringify(opts?.gh)} for the row ${JSON.stringify(row?.name)}; an empty program name would report the row as unreadable instead of the tool as missing`);
  if (row.kind === "npm-latest") return readNpm(opts, row, root, env);
  const path = row.kind === "gh-branch" ? `repos/${row.repo}/commits/${row.branch}` : `repos/${row.repo}/releases/latest`;
  const read = json(runProgram(opts, { bin: opts.gh, args: ["api", path] }, root, env));
  if (!read.ok) return read;
  if (row.kind === "gh-branch") return readBranchPayload(read);
  if (!read.payload?.tag_name) return { ok: false, why: "the release payload carries no tag" };
  return { ok: true, version: read.payload.tag_name, at: read.payload.published_at ?? "" };
}

export function judgeDependencyRow(row, read, now, soakMs) {
  assert(typeof row?.kind === "string" && row.kind !== "", `judgeDependencyRow states the verdict for the row ${JSON.stringify(row?.name)} from its kind ${JSON.stringify(row?.kind)}; an unkinded row would be judged as a release and its pin compared to nothing`);
  assert(read !== null && typeof read === "object", `judgeDependencyRow reads the outcome of the read ${JSON.stringify(read)} for the row ${JSON.stringify(row?.name)}; a read that is not a result object would report a row it never read`);
  if (row.kind === "unchecked") return { state: "unchecked" };
  if (!read.ok) return { state: "unreadable", why: read.why };
  const behind = row.kind === "gh-branch" ? read.sha !== row.pin : compareVersions(read.version, row.pin);
  if (behind === null) return { state: "unreadable", why: `the pin is not a version: ${row.pin}` };
  if (!behind) return { state: "current", constraint: row.kind === "gh-branch" ? "the tip is the pin" : "the pin satisfies it" };
  if (inSoak(read, now, soakMs)) return { state: "held", at: read.at };
  return { state: "stale", constraint: constraintOf(row, read) };
}

function inSoak(read, now, soakMs) {
  assert(Number.isFinite(now) && now > 0, `inSoak measures the release ${JSON.stringify(read?.at)} against the clock ${JSON.stringify(now)}, which is the run's own Date.now(); a clock that is not a timestamp would hold every row outside the soak window`);
  assert(Number.isFinite(soakMs) && soakMs >= 0, `inSoak holds a stale row for ${JSON.stringify(soakMs)} milliseconds, the --soak-hours the run was given; a negative window would hold rows the operator asked to see`);
  const at = Date.parse(read.at ?? "");
  return Boolean(read.at) && soakMs > 0 && Number.isFinite(at) && now - at < soakMs;
}

function constraintOf(row, read) {
  assert(typeof row?.kind === "string" && row.kind !== "", `constraintOf explains the stale row ${JSON.stringify(row?.name)} by its kind ${JSON.stringify(row?.kind)}, which decides whether a declared range applies at all`);
  assert(typeof read?.version === "string" && read.version !== "", `constraintOf judges ${JSON.stringify(read?.version)} against the range ${JSON.stringify(row?.constraint)}; an empty read would judge the range against nothing and call it satisfied`);
  if (row.kind === "gh-branch") return "a branch, so every newer commit is the finding";
  if (!row.constraint) return "the pin is exact, so no range applies";
  const allowed = allows(row.constraint, read.version);
  return allowed === null ? "the declared range cannot be read" : allowed ? "the declared range still allows it" : "the declared range excludes it";
}

function reportRow(row, verdict, read, opts) {
  assert(typeof row?.name === "string" && row.name !== "", `reportRow names the row it reports as ${JSON.stringify(row?.name)}; an unnamed row would print a stale finding nobody can act on`);
  assert(verdict !== null && typeof verdict?.state === "string", `reportRow prints the verdict ${JSON.stringify(verdict)} the judge returned; a verdict without a state would print no line at all and leave the row unreported`);
  if (verdict.state === "stale") console.log(`dependency-check: stale ${row.name} — pinned ${row.pin}, latest ${read.version} (${verdict.constraint})`);
  else if (verdict.state === "unreadable") console.log(`dependency-check: unreadable ${row.name} — ${verdict.why}`);
  else if (verdict.state === "held") console.log(`dependency-check: held ${row.name} — released ${verdict.at}, inside the ${opts.soakHours}h soak window`);
  else if (verdict.state === "unchecked") console.log(`dependency-check: unchecked ${row.name} — ${row.reason}`);
}

const SKIP_SYNC = ["unreadable", "held", "unchecked"];

function judgeRow(row, at, soakMs) {
  const { opts, root, now, env } = at;
  assert(typeof row?.kind === "string" && row.kind !== "", `judgeRow reads and judges the row ${JSON.stringify(row?.name)} by its kind ${JSON.stringify(row?.kind)}; an unkinded row would be read as a release and reported unreadable`);
  assert(Number.isFinite(soakMs) && soakMs >= 0, `judgeRow hands the judge a soak window of ${JSON.stringify(soakMs)} milliseconds, scaled from the --soak-hours it was given`);
  const read = row.kind === "unchecked" ? { ok: true } : readLatest(opts, row, root, env);
  return { read, verdict: judgeDependencyRow(row, read, now, soakMs) };
}

export function checkDependencies({ root, opts, now = Date.now(), env = process.env }) {
  assert(typeof root === "string" && root !== "", `checkDependencies judges every row of the manifest under ${JSON.stringify(root)}; an empty root would read the tree this process happens to sit in`);
  assert(opts !== null && typeof opts === "object", `checkDependencies runs its reads with the options ${JSON.stringify(opts)} — the repository, the tools and the soak window the caller resolved`);
  return withNpmCache(env, (child) => judgeAll({ root, opts, now, env: child }));
}

function judgeAll({ root, opts, now, env }) {
  const at = { opts, root, now, env };
  assert(Number.isFinite(now), `judgeAll stamps every verdict with the clock ${JSON.stringify(now)}, the moment the run started; a non-timestamp clock would hold stale rows outside the soak window on a date nobody chose`);
  const rows = manifest({ root });
  const tracker = openTracker(opts, root, opts.repo);
  const tickets = standingTickets(opts, root, opts.repo);
  assert(tickets === null || tickets instanceof Map, `judgeAll files every stale row against the standing tickets it was handed as ${typeof tickets}; a ticket set that is not a map would file a duplicate for a dependency that already carries one`);
  const blind = tickets === null;
  if (blind) console.error("dependency-check: the standing tickets could not be read — no write at all this run, the next one retries");
  const tally = { current: 0, stale: 0, held: 0, unchecked: 0, unreadable: 0 };
  let refused = blind;
  for (const row of rows) {
    const { read, verdict } = judgeRow(row, { opts, root, now, env }, opts.soakHours * 3600_000);
    tally[verdict.state] += 1;
    reportRow(row, verdict, read, opts);
    if (verdict.state === "unreadable") refused = true;
    if (SKIP_SYNC.includes(verdict.state) || blind) continue;
    if (syncTicket(tracker, row, { verdict, read }, tickets.get(row.name)) === "refused") refused = true;
  }
  console.log(`dependency-check: ${rows.length} row(s) — ${tally.current} current, ${tally.stale} stale, ${tally.held} in soak, ${tally.unchecked} declared uncheckable, ${tally.unreadable} unreadable${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return refused ? 1 : 0;
}

function main() {
  const opts = parseDependencyCheckArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = opts.root ?? (toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd());
  assert(typeof root === "string" && root !== "", `main judges the tree at ${JSON.stringify(root)}, the git toplevel or the working directory; an empty root would read every manifest as missing`);
  assert(Number.isFinite(opts.soakHours), `main hands the run a soak window of ${JSON.stringify(opts.soakHours)} hours, and a stale row inside it is reported and kept rather than filed`);
  const resolved = opts.repo ?? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).stdout?.trim();
  if (!resolved) { console.error("dependency-check: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  try { process.exit(checkDependencies({ root, opts: { ...opts, repo: resolved }, now: opts.nowMs })); } catch (e) { console.error(`dependency-check: the manifest could not be read — ${e.message}`); process.exit(1); }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) main();