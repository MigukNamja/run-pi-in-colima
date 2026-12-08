import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, relative } from "node:path";

export const TRACKING_TICKET = "#1612";
const BLOCK = /^# \/\/\/ script[ \t]*\r?\n((?:#(?: .*)?\r?\n)*?)# \/\/\/[ \t]*$/m;
const DEP_LINE = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;

export function parseHeader(text) {
  const m = BLOCK.exec(text);
  if (!m) return null;
  const body = m[1].split(/\r?\n/).map((l) => l.replace(/^# ?/, "")).join("\n");
  const d = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(body);
  if (!d) return [];
  return [...d[1].replace(/#.*$/gm, "").matchAll(DEP_LINE)].map((x) => x[1] ?? x[2]);
}

export function findScripts(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".py")) {
        const text = readFileSync(p, "utf8");
        if (/^# \/\/\/ script/m.test(text)) out.push({ path: p, text });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export function resolveOffline(deps, uv = process.env.UV_BIN || "uv") {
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
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    return [{ script: root, status: "unknown", detail: "skills directory not readable" }];
  }
  return findScripts(root).map(({ path, text }) => {
    const rel = relative(root, path);
    let deps;
    try { deps = parseHeader(text); } catch (e) { return { script: rel, status: "unknown", detail: e.message }; }
    if (deps === null) return { script: rel, status: "unknown", detail: "PEP 723 header unreadable" };
    if (deps.length === 0) return { script: rel, status: "resolved", deps };
    return { script: rel, deps, ...resolveOffline(deps, uv) };
  });
}

export function report(results) {
  const lines = [];
  for (const r of results.filter((x) => x.status !== "resolved")) {
    const what = r.status === "unresolved" ? `UNRESOLVED ${(r.deps || []).join(", ")}` : "UNKNOWN";
    lines.push(`${what}: ${r.script}${r.detail ? ` (${r.detail})` : ""} — remedy: human install ticket ${TRACKING_TICKET}; this check installs nothing`);
  }
  const code = results.some((r) => r.status === "unresolved") ? 1 : results.some((r) => r.status === "unknown") ? 2 : 0;
  return { code, text: lines.join("\n") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.argv[2] || process.env.SKILLS_DIR || join(homedir(), ".agents", "skills");
  const { code, text } = report(checkSkills(root));
  if (text) console.error(text);
  process.exit(code);
}
