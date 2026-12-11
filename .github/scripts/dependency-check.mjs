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
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { json, run } from "./dependency-io.mjs";
import { standingTickets, syncTicket } from "./dependency-tickets.mjs";

const TOOL_FIELDS = 10;
const TOOLS_LIST = "vito/cezar/lib/tools.list";
const NPM_LOCK = "package-lock.json";
const DEFAULTS = { dryRun: false, root: null, repo: null, gh: "gh", npm: "npm", soakHours: 24 };
const UNCHECKED_REASONS = { repowise: "its pin is a PyPI version and PyPI is unreachable from the sandbox by design (#1403)" };
const UNCHECKED_FALLBACK = "a custom row whose pin lives outside the manifest, so no read here can judge it";

const FLAGS = {
  "--dry-run": (opts) => { opts.dryRun = true; },
  "--repo": (opts, argv, i) => { opts.repo = argv[++i] || null; return i; },
  "--root": (opts, argv, i) => { opts.root = argv[++i] || null; return i; },
  "--gh": (opts, argv, i) => { opts.gh = argv[++i] || "gh"; return i; },
  "--npm": (opts, argv, i) => { opts.npm = argv[++i] || "npm"; return i; },
  "--soak-hours": (opts, argv, i) => {
    opts.soakHours = Number(argv[++i]);
    if (!Number.isFinite(opts.soakHours) || opts.soakHours < 0) return false;
    return i;
  },
};

export function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = FLAGS[a];
    if (!flag) { console.error(`dependency-check: unknown argument ${a}`); return null; }
    const next = flag(opts, argv, i);
    if (next === false) return null;
    if (typeof next === "number") i = next;
  }
  return opts;
}

export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.+-]+))?/.exec(String(text ?? "").trim());
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? "" } : null;
}

export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (const key of ["major", "minor", "patch"]) if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return prereleaseOrder(x.pre, y.pre);
}

function prereleaseOrder(a, b) {
  const x = a.split("."), y = b.split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const cmp = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i]) ? +x[i] - +y[i] : x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0;
    if (cmp !== 0) return cmp < 0 ? -1 : 1;
  }
  return 0;
}

const HEADS = { ">=": (c) => c >= 0, ">": (c) => c > 0, "<=": (c) => c <= 0, "<": (c) => c < 0 };

export function allows(range, version) {
  const r = String(range ?? "").trim();
  if (r === "" || r === "*" || r === "latest") return true;
  const base = parseVersion(r.replace(/^[\^~><=]+/, ""));
  if (!base || !parseVersion(version)) return null;
  const head = /^[<>=~^]/.exec(r)?.[0] ?? "";
  const cmp = compareVersions(version, `${base.major}.${base.minor}.${base.patch}`);
  if (HEADS[head]) return HEADS[head](cmp);
  if (!head) return compareVersions(version, r) === 0;
  return compareVersions(version, upperOf(r, base)) < 0;
}

function upperOf(range, base) {
  if (range[0] !== "^") return `${base.major}.${base.minor + 1}.0`;
  if (base.major > 0) return `${base.major + 1}.0.0`;
  return base.minor > 0 ? `0.${base.minor + 1}.0` : `0.0.${base.patch + 1}`;
}

function toolRow(f) {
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
  const rows = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const f = line.split("|");
    if (f.length !== TOOL_FIELDS) throw new Error(`a tools.list row has ${f.length} fields, want ${TOOL_FIELDS}`);
    const row = toolRow(f);
    if (row) rows.push(row);
  }
  return rows;
}

function npmRows(pkg, lock) {
  const declared = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  return Object.entries(declared).map(([name, range]) => {
    const pin = lock?.packages?.[`node_modules/${name}`]?.version ?? "";
    return pin
      ? { name, kind: "npm-latest", pin, constraint: String(range), pinPath: NPM_LOCK }
      : { name, kind: "unchecked", reason: "package-lock.json carries no entry for it" };
  });
}

export function manifest({ root }) {
  const read = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
  return [...toolRows(readFileSync(join(root, TOOLS_LIST), "utf8")), ...npmRows(read("package.json"), read(NPM_LOCK))];
}

export function withNpmCache(env, body) {
  if (env.npm_config_cache) return body({ ...env });
  const cache = mkdtempSync(join(tmpdir(), "dependency-check-npm-cache-"));
  try {
    return body({ ...env, npm_config_cache: cache });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

function readNpm(opts, row, root, env) {
  const listing = run(opts, opts.npm, ["view", row.name, "version"], root, env);
  if (!listing.ok) return listing;
  const version = listing.out.trim();
  return parseVersion(version) ? { ok: true, version } : { ok: false, why: version ? `the answer is not a version: ${version.split("\n")[0]}` : "the answer was empty" };
}

function readBranchPayload(read) {
  if (!read.payload?.sha) return { ok: false, why: "the commit payload carries no sha" };
  return { ok: true, version: read.payload.sha.slice(0, 12), sha: read.payload.sha, at: read.payload.commit?.committer?.date ?? "" };
}

export function readLatest(opts, row, root, env = process.env) {
  if (row.kind === "npm-latest") return readNpm(opts, row, root, env);
  const path = row.kind === "gh-branch" ? `repos/${row.repo}/commits/${row.branch}` : `repos/${row.repo}/releases/latest`;
  const read = json(run(opts, opts.gh, ["api", path], root, env));
  if (!read.ok) return read;
  if (row.kind === "gh-branch") return readBranchPayload(read);
  if (!read.payload?.tag_name) return { ok: false, why: "the release payload carries no tag" };
  return { ok: true, version: read.payload.tag_name, at: read.payload.published_at ?? "" };
}

export function judge(row, read, now, soakMs) {
  if (row.kind === "unchecked") return { state: "unchecked" };
  if (!read.ok) return { state: "unreadable", why: read.why };
  const behind = row.kind === "gh-branch" ? read.sha !== row.pin : compareVersions(read.version, row.pin);
  if (behind === null) return { state: "unreadable", why: `the pin is not a version: ${row.pin}` };
  if (!behind) return { state: "current", constraint: row.kind === "gh-branch" ? "the tip is the pin" : "the pin satisfies it" };
  if (inSoak(read, now, soakMs)) return { state: "held", at: read.at };
  return { state: "stale", constraint: constraintOf(row, read) };
}

function inSoak(read, now, soakMs) {
  const at = Date.parse(read.at ?? "");
  return Boolean(read.at) && soakMs > 0 && Number.isFinite(at) && now - at < soakMs;
}

function constraintOf(row, read) {
  if (row.kind === "gh-branch") return "a branch, so every newer commit is the finding";
  if (!row.constraint) return "the pin is exact, so no range applies";
  const allowed = allows(row.constraint, read.version);
  return allowed === null ? "the declared range cannot be read" : allowed ? "the declared range still allows it" : "the declared range excludes it";
}

function reportRow(row, verdict, read, opts) {
  if (verdict.state === "stale") console.log(`dependency-check: stale ${row.name} — pinned ${row.pin}, latest ${read.version} (${verdict.constraint})`);
  else if (verdict.state === "unreadable") console.log(`dependency-check: unreadable ${row.name} — ${verdict.why}`);
  else if (verdict.state === "held") console.log(`dependency-check: held ${row.name} — released ${verdict.at}, inside the ${opts.soakHours}h soak window`);
  else if (verdict.state === "unchecked") console.log(`dependency-check: unchecked ${row.name} — ${row.reason}`);
}

const SKIP_SYNC = ["unreadable", "held", "unchecked"];

function judgeRow(row, opts, root, now, soakMs, env) {
  const read = row.kind === "unchecked" ? { ok: true } : readLatest(opts, row, root, env);
  return { read, verdict: judge(row, read, now, soakMs) };
}

export function checkDependencies({ root, opts, now = Date.now(), env = process.env }) {
  return withNpmCache(env, (child) => judgeAll({ root, opts, now, env: child }));
}

function judgeAll({ root, opts, now, env }) {
  const rows = manifest({ root });
  const tickets = standingTickets(opts, root, opts.repo);
  const blind = tickets === null;
  if (blind) console.error("dependency-check: the standing tickets could not be read — no write at all this run, the next one retries");
  const tally = { current: 0, stale: 0, held: 0, unchecked: 0, unreadable: 0 };
  let refused = blind;
  for (const row of rows) {
    const { read, verdict } = judgeRow(row, opts, root, now, opts.soakHours * 3600_000, env);
    tally[verdict.state] += 1;
    reportRow(row, verdict, read, opts);
    if (verdict.state === "unreadable") refused = true;
    if (SKIP_SYNC.includes(verdict.state) || blind) continue;
    if (syncTicket(opts, root, opts.repo, row, verdict, read, tickets.get(row.name)) === "refused") refused = true;
  }
  console.log(`dependency-check: ${rows.length} row(s) — ${tally.current} current, ${tally.stale} stale, ${tally.held} in soak, ${tally.unchecked} declared uncheckable, ${tally.unreadable} unreadable${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return refused ? 1 : 0;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = opts.root ?? (toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd());
  const resolved = opts.repo ?? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).stdout?.trim();
  if (!resolved) { console.error("dependency-check: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  try { process.exit(checkDependencies({ root, opts: { ...opts, repo: resolved } })); } catch (e) { console.error(`dependency-check: the manifest could not be read — ${e.message}`); process.exit(1); }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) main();