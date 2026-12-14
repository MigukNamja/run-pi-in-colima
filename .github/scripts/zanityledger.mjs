#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, accessSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { skipVerdict, render } from "./gateverdict.mjs";

const LEDGER = ".zanity-confirmed.json";
const MODEL_LAYERS = ["infer", "semantic"];

const entryKey = (e) => {
  assert(typeof e.rule === "string", `entryKey keys a confirmed finding on its rule, and this entry carries ${typeof e.rule}`);
  assert(typeof e.unit_name === "string", `entryKey keys a confirmed finding on its unit_name, and this entry carries ${typeof e.unit_name}`);
  const key = `${e.rule}\t${e.path}\t${e.unit_name}`;
  assert(key.split("\t").length === 3, `entryKey built ${JSON.stringify(key)}, whose fields do not split back into rule, path and unit, so two different entries read as one`);
  return key;
};

const parseLedger = (text) => {
  assert(typeof text === "string", `parseLedger reads ${typeof text} as the body of ${LEDGER}`);
  const rows = JSON.parse(text);
  assert(Array.isArray(rows), `${LEDGER} holds ${typeof rows}, and removedEntries filters an array of entries against the head`);
  for (const row of rows) {
    assert(typeof row === "object", `an entry of ${LEDGER} is ${typeof row}, and every reader takes a rule, a path and a unit_name off it`);
  }
  return rows;
};

function readHead(root) {
  assert(typeof root === "string" && root !== "", `readHead looks for ${LEDGER} under ${JSON.stringify(root)}, and an empty root reads the ledger of whichever directory this process happens to be in`);
  const file = join(root, LEDGER);
  const rows = existsSync(file) ? parseLedger(readFileSync(file, "utf8")) : [];
  assert(Array.isArray(rows), `readHead produced ${typeof rows} for ${file}, and runGate turns every entry into a refusal`);
  return rows;
}

function readBase(root, env) {
  assert(typeof root === "string" && root !== "", `readBase runs git merge-base in ${JSON.stringify(root)} to find the ledger the base commit confirmed`);
  assert(typeof env === "object", `readBase reads VERIFY_BASE out of ${typeof env}, and the fallback asks git for a merge-base it has no ref to start from`);
  let base = env.VERIFY_BASE;
  if (!base) {
    const mb = spawnSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8" });
    base = mb.status === 0 ? mb.stdout.trim() : "";
  }
  if (!base) return [];
  const show = spawnSync("git", ["show", `${base}:${LEDGER}`], { cwd: root, encoding: "utf8" });
  const rows = show.status === 0 ? parseLedger(show.stdout) : [];
  assert(Array.isArray(rows), `readBase produced ${typeof rows} for ${LEDGER} at ${base}, and removedEntries filters it against the head`);
  return rows;
}

function removedEntries(base, head) {
  assert(Array.isArray(base) && Array.isArray(head), `removedEntries compares ${typeof base} against ${typeof head}, and both are parsed ledgers`);
  const kept = new Set(head.map(entryKey));
  assert(kept.size === head.length, `${LEDGER} holds ${head.length} entries under ${kept.size} keys, so an entry still open in the head reads as removed`);
  return base.filter((e) => !kept.has(entryKey(e)));
}

const escape = (s) => {
  assert(typeof s === "string", `escape quotes ${typeof s} for a RegExp, and only text has characters to quote`);
  const out = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert(out.length >= s.length, `escape returned ${JSON.stringify(out)} for ${JSON.stringify(s)}, which is shorter than what went in, so a metacharacter was dropped from the pattern`);
  return out;
};

const DECL = /^\s*(?:export\s+)?(?:async\s+)?(?:def|function\*?|fn|func|class)\s+\w+|^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:function|\()|^\s*(?:async\s+)?(?!(?:if|for|while|switch|catch|with|return|else)\b)\w+\s*\([^)]*\)\s*\{\s*$/;

const declares = (line, name) => {
  assert(typeof name === "string" && name !== "", `declares looks for a declaration of ${JSON.stringify(name)}, and an empty name matches the head of every declaration in the file`);
  assert(typeof line === "string", `declares tests ${typeof line} against the three declaration forms, and a line that is not text locates nothing`);
  const n = escape(name);
  const head = new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:def|function\\*?|fn|func|class)\\s+${n}\\b`);
  const bound = new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:function|\\()`);
  const method = new RegExp(`^\\s*(?:async\\s+)?${n}\\s*\\([^)]*\\)\\s*\\{\\s*$`);
  return head.test(line) || bound.test(line) || method.test(line);
};

function locateUnit(root, path, name) {
  assert(typeof path === "string" && path !== "", `locateUnit reads ${JSON.stringify(path)} under ${root}, and an empty path is the directory itself: it exists and cannot be read as text`);
  assert(typeof name === "string" && name !== "", `locateUnit looks for the declaration of ${JSON.stringify(name)}, the unit a ledger entry names, and an empty one matches the first declaration it finds`);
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
  const out = { span: { from: start + 1, to: end } };
  assert(out.span.from <= out.span.to, `locateUnit placed ${name} on lines ${out.span.from}..${out.span.to} of a ${lines.length}-line file, so judgeRemoval looks for the finding outside the function it named`);
  return out;
}

function configuredUrl(root, layer) {
  assert(typeof root === "string" && root !== "", `configuredUrl reads zanity.toml under ${JSON.stringify(root)}, and an empty root reads the file in this process's directory, which may be another checkout`);
  assert(typeof layer === "string" && layer !== "", `configuredUrl looks for the section of the ${JSON.stringify(layer)} layer, and an empty section name matches the first section that is not another`);
  const file = join(root, "zanity.toml");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const section = text.split(/^\[/m).find((s) => s.startsWith(`${layer}]`)) ?? "";
  const m = section.match(/^\s*url\s*=\s*"([^"]+)"/m);
  return m ? m[1] : "";
}

function probeTarget(url) {
  const target = new URL(url);
  assert(target.protocol === "http:" || target.protocol === "https:", `answers probes ${JSON.stringify(url)} over ${target.protocol}, and the ledger store answers HEAD over http or https — any other scheme reaches a loader this gate never meant to ask`);
  assert(target.username === "" && target.password === "", `answers probes ${JSON.stringify(url)} with credentials in the url, and a HEAD that carries them sends the ledger store's token to whatever host the url names`);
  assert(target.hostname !== "", `answers parsed ${JSON.stringify(url)} into no host, and a fetch of a url with no host resolves against whatever the runtime picks`);
  return target.href;
}

async function answers(url) {
  assert(typeof url === "string", `answers is asked whether ${JSON.stringify(url)} answers, and fetch reads a url, not ${typeof url}`);
  assert(typeof AbortSignal.timeout === "function", `answers bounds the HEAD with AbortSignal.timeout, and without it the throw is caught and the model layer is reported unreachable instead of as a runtime that cannot bound the wait`);
  if (!url) return false;
  let answered = false;
  let target = null;
  try {
    target = probeTarget(url);
  } catch (e) {
    assert(typeof e?.message === "string" && e.message !== "", `answers refused ${JSON.stringify(url)} with ${JSON.stringify(e)}, and a refusal that names nothing reads as an unreachable store rather than a configured one this gate will not probe`);
    throw e;
  }
  try {
    await fetch(target, { method: "HEAD", signal: AbortSignal.timeout(2000) });
    answered = true;
  } catch {
    answered = false;
  }
  assert(answered === true || answered === false, `answers settled on ${JSON.stringify(answered)} for ${url}, and the ledger records the model layer as answered or not on exactly this value`);
  return answered;
}

function defaultedStoreEnv(root, env) {
  assert(typeof env === "object", `defaultedStoreEnv copies ${typeof env} to add a store path, and the spread below reads its keys`);
  if (env.ZANITY_STORE) return env;
  const uid = typeof process.getuid === "function" ? process.getuid() : "u";
  const candidates = [join(root, "tmp", "zanity"), join(tmpdir(), `zanity-ledger-${uid}`)];
  let store = "";
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      store = join(dir, "store.db");
      break;
    } catch {
      continue;
    }
  }
  assert(store === "" || candidates.some((dir) => store.startsWith(dir)), `defaultedStoreEnv handed zanity the store ${store}, which is in none of the directories it proved writable, so the answer store lands where zanity cannot write it`);
  return store === "" ? env : { ...env, ZANITY_STORE: store };
}

const TIMEOUT_FALLBACK_SECS = 600;

function timeoutSecs(env) {
  assert(typeof env === "object", `timeoutSecs reads ZANITY_TIMEOUT_SECS out of ${typeof env}, and a hung model layer would run to the fallback unnoticed`);
  const raw = String(env.ZANITY_TIMEOUT_SECS ?? "").trim();
  const secs = /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : TIMEOUT_FALLBACK_SECS;
  assert(Number.isInteger(secs) && secs > 0, `timeoutSecs read ${JSON.stringify(raw)} out of ZANITY_TIMEOUT_SECS and settled on ${secs} seconds, which is not a wait runLayer can end`);
  return secs;
}

function layerError(layer, r, secs) {
  assert(typeof layer === "string" && layer !== "", `layerError names the ${JSON.stringify(layer)} layer in the skip it prints, and an empty name leaves the reader nothing to look for in zanity.toml`);
  assert(typeof r === "object", `layerError reads the spawn result ${typeof r}, and its status and stderr are the only account of why the layer did not answer`);
  if (r.error?.code === "ETIMEDOUT") return `zanity check --${layer} did not finish within ${secs}s and was killed`;
  const tail = (r.stderr || r.error?.message || "").trim().split("\n").pop();
  return `zanity check --${layer} exited ${r.status ?? "without running"}: ${tail}`;
}

function runLayer(root, layer, paths, env) {
  assert(Array.isArray(paths), `runLayer runs zanity check --${layer} over ${typeof paths}, and spawnSync would be handed the array's own text as one path`);
  assert(typeof root === "string" && root !== "", `runLayer runs zanity in ${JSON.stringify(root)}, and an empty cwd runs it in this process's directory instead of the repository`);
  const bin = env.ZANITY_BIN || "zanity";
  const opts = { cwd: root, env: defaultedStoreEnv(root, env), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: timeoutSecs(env) * 1000, killSignal: "SIGKILL" };
  const r = spawnSync(bin, ["check", `--${layer}`, "--json", ...paths], opts);
  if (r.error || (r.status !== 0 && r.status !== 1)) return { error: layerError(layer, r, timeoutSecs(env)) };
  let findings = null;
  try {
    findings = JSON.parse(r.stdout || "[]");
  } catch {
    return { error: `zanity check --${layer} printed no readable JSON` };
  }
  assert(Array.isArray(findings), `zanity check --${layer} printed ${typeof findings}, and modelRun spreads its findings into the list judgeRemoval searches`);
  return { findings };
}

function removalScope(root, removals) {
  assert(Array.isArray(removals), `removalScope narrows ${typeof removals} down to the files the model re-run has to look at`);
  const paths = new Set();
  for (const e of removals) {
    assert(typeof e.path === "string", `a ledger entry removed from ${LEDGER} names ${typeof e.path} as its file, and join() would build a path out of the word undefined`);
    if (existsSync(join(root, e.path))) paths.add(e.path);
  }
  return [...paths];
}

async function modelRun(root, env, log, scope) {
  assert(typeof log === "function", `modelRun reports every layer it could not ask through log, which is ${typeof log}`);
  assert(Array.isArray(scope), `modelRun re-runs the model over ${typeof scope}, and spawnSync would be handed that value as one path`);
  const out = { ran: [], findings: [], errors: [], skipped: [] };
  let nothingToVerify = 0;
  for (const layer of MODEL_LAYERS) {
    const url = configuredUrl(root, layer);
    if (!(await answers(url))) {
      log(url ? `zanity-ledger: SKIP ${layer} — ${url} does not answer; the model re-run was not performed` : `zanity-ledger: SKIP ${layer} — no url is configured; the model re-run was not performed`);
      out.skipped.push(`${layer}: ${url || "no url configured"} does not answer`);
      continue;
    }
    if (!scope.length) {
      nothingToVerify += 1;
      log(`zanity-ledger: ${layer} — no ledger entry was removed, so the model had nothing to verify`);
      continue;
    }
    const r = runLayer(root, layer, scope, env);
    if (r.error) { out.errors.push(`${layer}: ${r.error}`); continue; }
    out.ran.push(layer);
    out.findings.push(...r.findings);
  }
  const settled = out.ran.length + out.skipped.length + out.errors.length + nothingToVerify;
  assert(settled === MODEL_LAYERS.length, `modelRun dispositioned ${settled} of the ${MODEL_LAYERS.length} model layers, so one was neither asked, skipped, reported as an error nor recorded as having nothing to verify`);
  return out;
}

const where = (e) => {
  assert(typeof e.rule === "string", `where names the rule of a confirmed finding in a push refusal, and this entry carries ${typeof e.rule}`);
  assert(typeof e.path === "string", `where names the file of a confirmed finding in a push refusal, and this entry carries ${typeof e.path}`);
  const at = `${e.rule} at ${e.path} in ${e.unit_name}`;
  assert(!at.includes("undefined"), `where built "${at}", which prints a field that is not there into the refusal a human has to act on`);
  return at;
};

function judgeRemoval(root, entry, model) {
  assert(typeof entry.rule === "string" && typeof entry.unit_name === "string", `judgeRemoval locates ${JSON.stringify(entry.unit_name)} in ${JSON.stringify(entry.path)} by the rule and the unit a ledger entry carries`);
  assert(Array.isArray(model.findings), `judgeRemoval asks whether the rule still fires using ${typeof model.findings}, which the model re-run collects for exactly that`);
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
  assert(typeof root === "string" && root !== "", `runGate reads the ledger and the base commit under ${JSON.stringify(root)}, the top level of the repository whose push it decides`);
  const head = readHead(root);
  const failures = head.map((e) => `open confirmed finding: ${where(e)} — stop the line; it refuses every push until a verified fix is landed from a machine whose model server answers`);
  const removals = removedEntries(readBase(root, env), head);
  const model = await modelRun(root, env, log, removalScope(root, removals));
  model.errors.forEach((e) => log(`zanity-ledger: SKIP ${e}; a model layer never refuses a push`));
  for (const entry of removals) {
    const why = judgeRemoval(root, entry, model);
    if (why) failures.push(`ledger entry removed without a verified fix: ${why}`);
  }
  const out = { failures, skipped: [...model.skipped, ...model.errors] };
  for (const f of out.failures) {
    assert(typeof f === "string" && f.length > 0, `runGate produced a refusal with no reason in it, and the push gate would exit 1 leaving a human nothing to fix`);
  }
  return out;
}

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const log = (m) => {
  assert(typeof m === "string", `log writes ${typeof m} to stderr as the reason a push was refused, and a refusal has to be readable`);
  assert(m.trim() !== "", `log prints a blank line, which reads as a bug in the gate rather than as a reason to stop the line`);
  process.stderr.write(`${m}\n`);
};

try {
  const { failures, skipped } = await runGate(root, process.env, log);
  failures.forEach((f) => log(`zanity-ledger: FAIL — ${f}`));
  if (!failures.length && skipped.length) log(render(skipVerdict("zanityledger", skipped)));
  process.exit(failures.length ? 1 : 0);
} catch (e) {
  log(`zanity-ledger: FAIL — ${e.message}`);
  process.exit(1);
}
