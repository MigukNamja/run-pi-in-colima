#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync, accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { skipVerdict, render } from "./gateverdict.mjs";

const LEDGER = ".zanity-confirmed.json";

const entryKey = (e) => `${e.rule}\t${e.path}\t${e.unit_name}`;

const parseLedger = (text) => {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error(`${LEDGER} is not an array`);
  return rows;
};

function readHead(root) {
  const file = join(root, LEDGER);
  return existsSync(file) ? parseLedger(readFileSync(file, "utf8")) : [];
}

function readBase(root, env) {
  let base = env.VERIFY_BASE;
  if (!base) {
    const mb = spawnSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8" });
    base = mb.status === 0 ? mb.stdout.trim() : "";
  }
  if (!base) return [];
  const show = spawnSync("git", ["show", `${base}:${LEDGER}`], { cwd: root, encoding: "utf8" });
  return show.status === 0 ? parseLedger(show.stdout) : [];
}

function removedEntries(base, head) {
  const kept = new Set(head.map(entryKey));
  return base.filter((e) => !kept.has(entryKey(e)));
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const DECL = /^\s*(?:export\s+)?(?:async\s+)?(?:def|function\*?|fn|func|class)\s+\w+|^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:function|\()|^\s*(?:async\s+)?(?!(?:if|for|while|switch|catch|with|return|else)\b)\w+\s*\([^)]*\)\s*\{\s*$/;

const declares = (line, name) => {
  const n = escape(name);
  const head = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|function\\*?|fn|func|class)\\s+${n}\\b`);
  const bound = new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:function|\\()`);
  const method = new RegExp(`^\\s*(?:async\\s+)?${n}\\s*\\([^)]*\\)\\s*\\{\\s*$`);
  return head.test(line) || bound.test(line) || method.test(line);
};

function locateUnit(root, path, name) {
  const file = join(root, path);
  if (!existsSync(file)) return { gone: true };
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  const start = lines.findIndex((l) => declares(l, name));
  if (start < 0) return new RegExp(`\\b${escape(name)}\\b`).test(text) ? { unlocatable: true } : { gone: true };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (DECL.test(lines[i])) { end = i; break; }
  }
  return { span: { from: start + 1, to: end } };
}

function configuredUrl(root, layer) {
  const file = join(root, "zanity.toml");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const section = text.split(/^\[/m).find((s) => s.startsWith(`${layer}]`)) ?? "";
  const m = section.match(/^\s*url\s*=\s*"([^"]+)"/m);
  return m ? m[1] : "";
}

async function answers(url) {
  if (!url) return false;
  try {
    await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

function defaultedStoreEnv(root, env) {
  if (env.ZANITY_STORE) return env;
  const uid = typeof process.getuid === "function" ? process.getuid() : "u";
  const candidates = [join(root, "tmp", "zanity"), join(tmpdir(), `zanity-ledger-${uid}`)];
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      return { ...env, ZANITY_STORE: join(dir, "store.db") };
    } catch {
      continue;
    }
  }
  return env;
}

const TIMEOUT_FALLBACK_SECS = 600;

function timeoutSecs(env) {
  const raw = String(env.ZANITY_TIMEOUT_SECS ?? "").trim();
  return /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : TIMEOUT_FALLBACK_SECS;
}

function layerError(layer, r, secs) {
  if (r.error?.code === "ETIMEDOUT") return `zanity check --${layer} did not finish within ${secs}s and was killed`;
  const tail = (r.stderr || r.error?.message || "").trim().split("\n").pop();
  return `zanity check --${layer} exited ${r.status ?? "without running"}: ${tail}`;
}

function runLayer(root, layer, paths, env) {
  const bin = env.ZANITY_BIN || "zanity";
  const opts = { cwd: root, env: defaultedStoreEnv(root, env), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: timeoutSecs(env) * 1000, killSignal: "SIGKILL" };
  const r = spawnSync(bin, ["check", `--${layer}`, "--json", ...paths], opts);
  if (r.error || (r.status !== 0 && r.status !== 1)) return { error: layerError(layer, r, timeoutSecs(env)) };
  try {
    return { findings: JSON.parse(r.stdout || "[]") };
  } catch {
    return { error: `zanity check --${layer} printed no readable JSON` };
  }
}

function removalScope(root, removals) {
  const paths = new Set();
  for (const e of removals) if (existsSync(join(root, e.path))) paths.add(e.path);
  return [...paths];
}

async function modelRun(root, env, log, scope) {
  const out = { ran: [], findings: [], errors: [], skipped: [] };
  for (const layer of ["infer", "semantic"]) {
    const url = configuredUrl(root, layer);
    if (!(await answers(url))) {
      log(url ? `zanity-ledger: SKIP ${layer} — ${url} does not answer; the model re-run was not performed` : `zanity-ledger: SKIP ${layer} — no url is configured; the model re-run was not performed`);
      out.skipped.push(`${layer}: ${url || "no url configured"} does not answer`);
      continue;
    }
    if (!scope.length) {
      log(`zanity-ledger: ${layer} — no ledger entry was removed, so the model had nothing to verify`);
      continue;
    }
    const r = runLayer(root, layer, scope, env);
    if (r.error) { out.errors.push(`${layer}: ${r.error}`); continue; }
    out.ran.push(layer);
    out.findings.push(...r.findings);
  }
  return out;
}

const where = (e) => `${e.rule} at ${e.path} in ${e.unit_name}`;

function judgeRemoval(root, entry, model) {
  const at = where(entry);
  const found = locateUnit(root, entry.path, entry.unit_name);
  if (found.gone) return null;
  if (found.unlocatable) return `${at} still appears in the file but its declaration could not be located, so the fix cannot be verified`;
  const { span } = found;
  if (model.ran.length === 0) return `${at} was edited, not removed, and no model server answered to verify the fix`;
  const fires = model.findings.some((f) => f.rule === entry.rule && f.path === entry.path && f.line >= span.from && f.line <= span.to);
  return fires ? `${at} still fires on the edited function` : null;
}

async function runGate(root, env, log) {
  const head = readHead(root);
  const failures = head.map((e) => `open confirmed finding: ${where(e)} — stop the line; it refuses every push until a verified fix is landed from a machine whose model server answers`);
  const removals = removedEntries(readBase(root, env), head);
  const model = await modelRun(root, env, log, removalScope(root, removals));
  model.errors.forEach((e) => log(`zanity-ledger: SKIP ${e}; a model layer never refuses a push`));
  for (const entry of removals) {
    const why = judgeRemoval(root, entry, model);
    if (why) failures.push(`ledger entry removed without a verified fix: ${why}`);
  }
  return { failures, skipped: [...model.skipped, ...model.errors] };
}

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const log = (m) => process.stderr.write(`${m}\n`);

try {
  const { failures, skipped } = await runGate(root, process.env, log);
  failures.forEach((f) => log(`zanity-ledger: FAIL — ${f}`));
  if (!failures.length && skipped.length) log(render(skipVerdict("zanityledger", skipped)));
  process.exit(failures.length ? 1 : 0);
} catch (e) {
  log(`zanity-ledger: FAIL — ${e.message}`);
  process.exit(1);
}
