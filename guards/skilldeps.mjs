import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative } from "node:path";

export const TRACKING_TICKET = "#1612";
const BLOCK = /^# \/\/\/ script[ \t]*\r?\n((?:#(?: .*)?\r?\n)*?)# \/\/\/[ \t]*$/m;
const DEP_LINE = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
const OUTSIDE_TREE = /^\.\.(?:[\/\\]|$)/;

export function parseHeader(text) {
  assert(typeof text === "string", `parseHeader reads one script file's text, got ${typeof text} — findScripts hands it readFileSync's utf8 result`);
  const m = BLOCK.exec(text);
  if (!m) return null;
  const body = m[1].split(/\r?\n/).map((l) => l.replace(/^# ?/, "")).join("\n");
  const d = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(body);
  if (!d) return [];
  const deps = [...d[1].replace(/#.*$/gm, "").matchAll(DEP_LINE)].map((x) => x[1] ?? x[2]);
  assert(deps.every((dep) => typeof dep === "string" && !dep.includes("#")), `a PEP 723 dependencies block yields its quoted strings with the comments stripped, and this one yielded ${JSON.stringify(deps)}`);
  return deps;
}

export function findScripts(root) {
  assert(typeof root === "string", `findScripts walks a skills directory by path, got ${typeof root} — the CLI resolves one from argv, SKILLS_DIR or the home skills tree`);
  const out = [];
  const walk = (dir) => {
    assert(typeof dir === "string", `the walk descends into a directory of the skills tree, got ${typeof dir}`);
    assert(!OUTSIDE_TREE.test(relative(root, dir)), `the walk descends only inside the skills tree ${root}, and ${dir} is outside it`);
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const name = e.name;
      const p = join(dir, name);
      if (e.isDirectory()) walk(p);
      else if (name.endsWith(".py")) {
        const text = readFileSync(p, "utf8");
        if (/^# \/\/\/ script/m.test(text)) out.push({ path: p, text });
      }
    }
  };
  walk(root);
  const scripts = out.sort((a, b) => (a.path < b.path ? -1 : 1));
  assert(scripts.every((s) => s.path.endsWith(".py") && !OUTSIDE_TREE.test(relative(root, s.path))), `findScripts collected ${scripts.length} .py scripts under ${root} for parseHeader to read, and one of them is not a .py file inside that tree`);
  return scripts;
}

export function resolveOffline(deps, uv = process.env.UV_BIN || "uv") {
  assert(Array.isArray(deps), `resolveOffline compiles one script's dependencies, got ${typeof deps} — checkSkills hands it the list parseHeader read`);
  assert(typeof uv === "string", `resolveOffline compiles with the uv binary named ${JSON.stringify(uv)}, got ${typeof uv} — UV_BIN names an executable path`);
  const r = spawnSync(uv, ["pip", "compile", "--offline", "--no-header", "-"], {
    input: deps.join("\n") + "\n",
    encoding: "utf8",
    timeout: 60000,
    env: { ...process.env, UV_OFFLINE: "1" },
  });
  if (r.error || r.signal) return { status: "unknown", detail: String(r.error?.message ?? `signal ${r.signal}`) };
  if (r.status === 0) return { status: "resolved" };
  const detail = (r.stderr || "").trim().split("\n").slice(-3).join(" ");
  return { status: r.status === 1 ? "unresolved" : "unknown", detail };
}

export function checkSkills(root, uv) {
  assert(typeof root === "string", `checkSkills audits a skills directory by path, got ${typeof root} — the CLI resolves one from argv, SKILLS_DIR or the home skills tree`);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [{ script: root, status: "unknown", detail: "skills directory not readable" }];
  }
  const found = findScripts(root);
  const rows = found.map(({ path, text }) => {
    const rel = relative(root, path);
    let deps;
    try { deps = parseHeader(text); } catch (e) { return { script: rel, status: "unknown", detail: e.message }; }
    if (deps === null) return { script: rel, status: "unknown", detail: "PEP 723 header unreadable" };
    if (deps.length === 0) return { script: rel, status: "resolved", deps };
    return { script: rel, deps, ...resolveOffline(deps, uv) };
  });
  assert(rows.length === found.length, `checkSkills answered ${rows.length} rows for the ${found.length} PEP 723 scripts under ${root}, so a row was dropped or doubled on the way`);
  return rows;
}

export function report(results) {
  assert(Array.isArray(results), `report prints the rows checkSkills answered, got ${typeof results} — the CLI hands it checkSkills' return value`);
  const lines = [];
  for (const r of results.filter((x) => x.status !== "resolved")) {
    const what = r.status === "unresolved" ? `UNRESOLVED ${(r.deps || []).join(", ")}` : "UNKNOWN";
    lines.push(`${what}: ${r.script}${r.detail ? ` (${r.detail})` : ""} — remedy: human install ticket ${TRACKING_TICKET}; this check installs nothing`);
  }
  const code = results.some((r) => r.status === "unresolved") ? 1 : results.some((r) => r.status === "unknown") ? 2 : 0;
  assert(code === 0 || lines.length > 0, `report returns exit code ${code} for the ${results.length} scripts it was handed, and no printed row names what is unresolved or unknown`);
  return { code, text: lines.join("\n") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2] || process.env.SKILLS_DIR || join(homedir(), ".agents", "skills");
  const { code, text } = report(checkSkills(root));
  if (text) console.error(text);
  process.exit(code);
}
