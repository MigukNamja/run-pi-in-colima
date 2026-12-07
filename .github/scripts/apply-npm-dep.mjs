#!/usr/bin/env node
/**
 * Seam: the npm-class apply step (#1446) — one apply command per dependency
 * class, and this is the npm half. npm dependencies apply inside the sandbox:
 * the credential proxy's npm route is GET-only and tarball fetches are GETs,
 * so `npm install <name>@<spec>` takes package.json and the lock here, then
 * the suites judge the result. The move is reversible by construction — the
 * command refuses to start on a dirty manifest or lock, and its failure path
 * names the exact revert.
 *
 * The dependency-surface ruling still holds over the outcome: the lockfile
 * edit is what .github/scripts/dependency-surface.json watches, so an apply
 * lands through a human ticket and an unattended session's commit carrying it
 * is refused at the hook, whatever AFK_HUMAN_ONLY says. This command moves
 * one pin for that ticket; it is not a provisioning script.
 *
 * Interface:
 *   node .github/scripts/apply-npm-dep.mjs <name>@<spec> [--npm BINARY]
 *   0 — installed, lock updated, suites green
 *   1 — a refusal: dirty manifest or lock, a failed install, a resolved
 *       version that is not the exact version asked for, or red suites
 *   2 — usage
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MANIFEST = "package.json";
const LOCK = "package-lock.json";
const EXACT_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REVERT = `git checkout -- ${MANIFEST} ${LOCK} && npm ci`;
const say = (line) => console.log(`apply-npm: ${line}`);
const refuse = (line) => { console.error(`apply-npm: ${line}`); return 1; };

const usage = [
  `usage: node .github/scripts/apply-npm-dep.mjs <name>@<spec> [--npm BINARY]`,
  "preconditions, up front:",
  "  - inside the sandbox: the credential proxy's npm route is GET-only and tarball fetches are GETs, so installs work here (measured for #1446)",
  "  - node and npm on PATH, and the suites green before the move — npm test is what judges it",
  `  - ${MANIFEST} and ${LOCK} clean in git — the move is reversible only from a clean start; revert is \`${REVERT}\``,
  "  - the lockfile edit lands through a human ticket: the dependency-surface gate refuses an agent commit carrying it",
].join("\n");

export function parseArgs(argv) {
  const opts = { npm: "npm" };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(usage); return { usage: true }; }
    if (a === "--npm") { opts.npm = argv[++i] ?? ""; continue; }
    if (a.startsWith("--") || pos.length > 0) return bad();
    pos.push(a);
  }
  const pair = pos.length === 1 ? splitSpec(pos[0]) : null;
  return pair ? { ...pair, ...opts } : bad();
}

const bad = () => { console.error(usage); return null; };

function splitSpec(arg) {
  const at = arg.lastIndexOf("@");
  if (at <= 0 || at === arg.length - 1) return null;
  return { name: arg.slice(0, at), spec: arg.slice(at + 1) };
}

const lockedVersion = (root, name) => {
  try {
    const lock = JSON.parse(readFileSync(join(root, LOCK), "utf8"));
    return lock?.packages?.[`node_modules/${name}`]?.version ?? null;
  } catch { return null; }
};

const savedRange = (root, name) => {
  try {
    const pkg = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
    return pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name] ?? null;
  } catch { return null; }
};

function requireClean(root) {
  const dirty = spawnSync("git", ["status", "--porcelain", "--", MANIFEST, LOCK], { cwd: root, encoding: "utf8" });
  if (dirty.status !== 0) return "git status failed — refusing to move a pin I cannot prove is clean";
  if (dirty.stdout.trim() !== "") return `${MANIFEST} or ${LOCK} carries uncommitted edits — the apply is reversible only from a clean start`;
  return null;
}

function installPin(root, name, spec, npm) {
  const install = spawnSync(npm, ["install", `${name}@${spec}`, "--no-audit", "--no-fund", "--save-exact"], { cwd: root, encoding: "utf8", timeout: 900000 });
  if (install.status !== 0) return { err: `\`${npm} install ${name}@${spec}\` failed (exit ${install.status}) — ${install.stderr.trim() || "see the output above"}; revert with \`${REVERT}\`` };
  const after = lockedVersion(root, name);
  if (!after) return { err: `${name} has no lock row under node_modules after the install — nothing to judge` };
  return { after };
}

function pinJudged(root, name, spec, after) {
  if (EXACT_RE.test(spec) && after !== spec) return `asked for the exact version ${spec} but the lock resolved ${after} — refusing to call that applied; revert with \`${REVERT}\``;
  const range = savedRange(root, name);
  if (range && range !== after) return `${MANIFEST} saved the range ${JSON.stringify(range)}, not the exact version ${after} — the pins here are exact; revert with \`${REVERT}\``;
  return null;
}

export function plan({ root, name, spec, npm }) {
  const dirty = requireClean(root);
  if (dirty) return refuse(dirty);
  const before = lockedVersion(root, name);
  say(`preconditions checked: clean manifest and lock, npm on PATH`);
  const installed = installPin(root, name, spec, npm);
  if (installed.err) return refuse(installed.err);
  say(`installed ${name} ${before ?? "unlisted"} -> ${installed.after} (asked for ${spec})`);
  const judged = pinJudged(root, name, spec, installed.after);
  if (judged) return refuse(judged);
  const suites = spawnSync(npm, ["test"], { cwd: root, stdio: "inherit" });
  if (suites.status !== 0) return refuse(`the suites are red after the install (exit ${suites.status}) — revert with \`${REVERT}\``);
  say(`suites green — the move is reversible with \`${REVERT}\`; commit it on a human ticket`);
  return 0;
}

const opts = parseArgs(process.argv.slice(2));
if (opts === null) process.exit(2);
if (!opts.usage) {
  console.log("preconditions: in the sandbox, npm on PATH, clean package.json and package-lock.json, and npm test green before the move");
  process.exit(plan({ root: process.cwd(), ...opts }));
}
