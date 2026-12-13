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
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MANIFEST = "package.json";
const LOCK = "package-lock.json";
const EXACT_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REVERT = `git checkout -- ${MANIFEST} ${LOCK} && npm ci`;
const PREFIX = "apply-npm: ";

const usage = [
  `usage: node .github/scripts/apply-npm-dep.mjs <name>@<spec> [--npm BINARY]`,
  "preconditions, up front:",
  "  - inside the sandbox: the credential proxy's npm route is GET-only and tarball fetches are GETs, so installs work here (measured for #1446)",
  "  - node and npm on PATH, and the suites green before the move — npm test is what judges it",
  `  - ${MANIFEST} and ${LOCK} clean in git — the move is reversible only from a clean start; revert is \`${REVERT}\``,
  "  - the lockfile edit lands through a human ticket: the dependency-surface gate refuses an agent commit carrying it",
].join("\n");

const emit = (stream, line) => {
  assert(stream === "out" || stream === "err", `emit picked a stream for ${JSON.stringify(String(line).slice(0, 40))} by the name ${JSON.stringify(stream)}, and the exit code is the only thing that says the apply stopped — a refusal written to stdout reads as progress`);
  assert(typeof line === "string" && line.length > 0, `emit wrote ${JSON.stringify(line)} to the operator as the reason the apply did what it did, and a value that is not text lands on the terminal as "undefined" in place of the revert it names`);
  (stream === "out" ? console.log : console.error)(`${PREFIX}${line}`);
};

function bad() {
  assert(typeof usage === "string" && usage.length > 0, `bad handed back the ${usage.length} characters of help the two wrong-invocation paths print, and a blank one leaves whoever typed the script with no way to learn the argument it wants`);
  assert(usage.startsWith("usage:"), `bad printed ${JSON.stringify(usage.slice(0, 12))} where the operator expects a line naming the argument, and help that does not read as help looks like an apply that ran`);
  console.error(usage);
  return null;
}

export function parseArgs(argv) {
  assert(Array.isArray(argv), `parseArgs reads ${typeof argv}, and its only caller hands it process.argv.slice(2), which is always an array`);
  assert(argv.every((a) => typeof a === "string"), `parseArgs matched ${JSON.stringify(argv.find((a) => typeof a !== "string"))} against its flags, and a non-string argument is not one this reader knows`);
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
  if (!pair) return bad();
  return { ...pair, ...opts };
}

function splitSpec(arg) {
  assert(typeof arg === "string" && arg.length > 0, `splitSpec splits ${JSON.stringify(arg)} at its last @, and a blank argument names nothing to install`);
  const at = arg.lastIndexOf("@");
  if (at <= 0 || at === arg.length - 1) return null;
  const out = { name: arg.slice(0, at), spec: arg.slice(at + 1) };
  assert(out.name.length > 0 && out.spec.length > 0, `splitSpec read ${JSON.stringify(arg)} as the name ${JSON.stringify(out.name)} at the spec ${JSON.stringify(out.spec)}, and plan installs \`${out.name}@${out.spec}\` — a blank half asks npm for something else`);
  return out;
}

const lockedVersion = (root, name) => {
  assert(typeof root === "string" && root.length > 0, `lockedVersion reads ${LOCK} under ${JSON.stringify(root)}, and an empty root would read a lockfile in the process's own directory`);
  assert(typeof name === "string" && name.length > 0, `lockedVersion looks the package ${JSON.stringify(name)} up under node_modules, and a blank name looks up a row that does not exist`);
  try {
    const lock = JSON.parse(readFileSync(join(root, LOCK), "utf8"));
    return lock?.packages?.[`node_modules/${name}`]?.version ?? null;
  } catch { return null; }
};

const savedRange = (root, name) => {
  assert(typeof root === "string" && root.length > 0, `savedRange reads ${MANIFEST} under ${JSON.stringify(root)}, and an empty root would read a manifest in the process's own directory`);
  assert(typeof name === "string" && name.length > 0, `savedRange looks the package ${JSON.stringify(name)} up in the manifest's dependencies, and a blank name reads a key that does not exist`);
  try {
    const pkg = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
    return pkg?.dependencies?.[name] ?? pkg?.devDependencies?.[name] ?? null;
  } catch { return null; }
};

function requireClean(root) {
  assert(typeof root === "string" && root.length > 0, `requireClean asks git about ${MANIFEST} and ${LOCK} in ${JSON.stringify(root)}, and an empty root would judge the process's own directory instead of the tree it is about to move`);
  const dirty = spawnSync("git", ["status", "--porcelain", "--", MANIFEST, LOCK], { cwd: root, encoding: "utf8" });
  assert(Number.isInteger(dirty.status) || dirty.status === null, `requireClean judged the tree on git's exit ${JSON.stringify(dirty.status)}, and a spawn that never ran carries no exit at all — plan would read a null status as the refusal below only by accident of the comparison`);
  assert(typeof dirty.stdout === "string", `requireClean read ${JSON.stringify(dirty.stdout)} as the list of uncommitted edits to ${MANIFEST} and ${LOCK}, and a spawn that produced no output is not a clean tree — it is a question this command cannot answer`);
  if (dirty.status !== 0) return "git status failed — refusing to move a pin I cannot prove is clean";
  if (dirty.stdout.trim() !== "") return `${MANIFEST} or ${LOCK} carries uncommitted edits — the apply is reversible only from a clean start`;
  return null;
}

function installPin(root, name, spec, npm) {
  assert(typeof name === "string" && name.length > 0 && spec.length > 0, `installPin runs \`${npm} install ${name}@${spec} --save-exact\`, and a blank half asks for a package other than the one parseArgs read`);
  assert(typeof npm === "string" && npm.length > 0, `installPin installs with ${JSON.stringify(npm)}, which is the binary the caller took from --npm or the default; an empty one spawns nothing`);
  const install = spawnSync(npm, ["install", `${name}@${spec}`, "--no-audit", "--no-fund", "--save-exact"], { cwd: root, encoding: "utf8", timeout: 900000 });
  if (install.status !== 0) return { err: `\`${npm} install ${name}@${spec}\` failed (exit ${install.status}) — ${install.stderr.trim() || "see the output above"}; revert with \`${REVERT}\`` };
  const after = lockedVersion(root, name);
  if (!after) return { err: `${name} has no lock row under node_modules after the install — nothing to judge` };
  return { after };
}

function pinJudged(root, name, spec, after) {
  assert(typeof after === "string" && after.length > 0, `pinJudged compares the lock's ${JSON.stringify(after)} with the spec asked for, and installPin calls it only once the install left a version to judge`);
  assert(typeof name === "string" && name.length > 0, `pinJudged looks ${JSON.stringify(name)} up in the manifest to check the range it saved, and a blank name reads a key that no dependency holds`);
  if (EXACT_RE.test(spec) && after !== spec) return `asked for the exact version ${spec} but the lock resolved ${after} — refusing to call that applied; revert with \`${REVERT}\``;
  const range = savedRange(root, name);
  if (range && range !== after) return `${MANIFEST} saved the range ${JSON.stringify(range)}, not the exact version ${after} — the pins here are exact; revert with \`${REVERT}\``;
  return null;
}

export function plan({ root, name, spec, npm }) {
  assert(typeof root === "string" && root.length > 0 && typeof name === "string" && name.length > 0, `plan moves the pin ${JSON.stringify(name)} in the tree at ${JSON.stringify(root)}, which is the pair parseArgs read off the command line`);
  assert(typeof npm === "string" && npm.length > 0, `plan installs with ${JSON.stringify(npm)} and then judges the move with that binary's test script; an empty one runs neither`);
  const dirty = requireClean(root);
  if (dirty) { emit("err", dirty); return 1; }
  const before = lockedVersion(root, name);
  emit("out", "preconditions checked: clean manifest and lock, npm on PATH");
  const installed = installPin(root, name, spec, npm);
  if (installed.err) { emit("err", installed.err); return 1; }
  emit("out", `installed ${name} ${before ?? "unlisted"} -> ${installed.after} (asked for ${spec})`);
  const judged = pinJudged(root, name, spec, installed.after);
  if (judged) { emit("err", judged); return 1; }
  const suites = spawnSync(npm, ["test"], { cwd: root, stdio: "inherit" });
  if (suites.status !== 0) { emit("err", `the suites are red after the install (exit ${suites.status}) — revert with \`${REVERT}\``); return 1; }
  emit("out", `suites green — the move is reversible with \`${REVERT}\`; commit it on a human ticket`);
  return 0;
}

const opts = parseArgs(process.argv.slice(2));
if (opts === null) process.exit(2);
if (!opts.usage) {
  console.log("preconditions: in the sandbox, npm on PATH, clean package.json and package-lock.json, and npm test green before the move");
  process.exit(plan({ root: process.cwd(), ...opts }));
}
