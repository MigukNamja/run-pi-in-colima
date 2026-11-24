import { readFileSync, readdirSync } from "node:fs";

export const RUN_PATH = [
  "bin/afk.sh",
  "bin/lib/slice/tpl/afk.sh.tpl",
  "bin/lib/launcherlib.sh",
  "bin/lib/nodedeps.sh",
  "bin/lib/safeinstall.sh",
  "bin/lib/platform.sh",
  "bin/lib/gitleakspin.sh",
  "bin/lib/image/imagebuild.sh",
  "bin/lib/image/imagebuildlib/build.sh",
  "bin/lib/image/imagebuildlib/frontend.sh",
  "afk-run/src/sandbox-setup.sh",
  "bin/lib/slice/afkslicelib/renderbuild.sh",
  "package.json",
];

export const RUN_PATH_DIRS = ["afk-run/src", ".sandcastle"];


const START = String.raw`(?:^|[;&|(]|"-c",\s*\x60|\$\(|\b(?:then|do|else|exec|command|run|si_curl\s+\w+\s+"[^"]*")\s)\s*`;

export const DOWNLOADERS = [
  { label: "npx-fetch", re: new RegExp(START + String.raw`npx\b(?!\s+--offline\b)`) },
  { label: "npm", re: new RegExp(START + String.raw`npm\b`) },
  { label: "curl", re: new RegExp(START + String.raw`curl\b`) },
  { label: "si_curl", re: /\bsi_curl\s+(?:host|linux)\b/ },
  { label: "wget", re: new RegExp(START + String.raw`wget\b`) },
  { label: "apt", re: new RegExp(START + String.raw`apt(?:-get)?\s+(?:install|update)\b`) },
  { label: "pip", re: new RegExp(START + String.raw`pip3?\s+install\b`) },
  { label: "docker-pull", re: new RegExp(START + String.raw`docker\s+(?:pull|build)\b`) },
  { label: "docker-run", re: new RegExp(START + String.raw`docker\s+run\b(?!.*--pull[= ]never\b)`) },
  { label: "git-clone", re: new RegExp(START + String.raw`git\s+(?:clone|fetch)\b`) },
  { label: "gh-network", re: new RegExp(START + String.raw`gh\s+(?:api|release)\b`) },
  { label: "safeinstall", re: new RegExp(String.raw`safeinstall\.sh\s+\S+\s+(?:ci|install|i)\b`) },
];

export function scanText(text) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    if (/^\s*(?:printf|echo|die|warn|info)\b/.test(line)) return;
    for (const d of DOWNLOADERS) if (d.re.test(line)) hits.push({ line: i + 1, label: d.label, text: line.trim() });
  });
  return hits;
}

function scriptLines(text) {
  return Object.values(JSON.parse(text).scripts ?? {}).join("\n");
}

const UNTRACKED_DIRS = new Set(["worktrees", "logs", "node_modules", "pi-sessions"]);

function sourceFiles(root, dir) {
  return readdirSync(`${root}/${dir}`, { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return UNTRACKED_DIRS.has(e.name) ? [] : sourceFiles(root, rel);
    return /\.m[jt]s$/.test(e.name) ? [rel] : [];
  });
}

export function runPathFiles(root) {
  return [...RUN_PATH, ...RUN_PATH_DIRS.flatMap((d) => sourceFiles(root, d))];
}

export function scanTree(root, files = runPathFiles(root)) {
  const out = {};
  for (const f of files) {
    const text = readFileSync(`${root}/${f}`, "utf8");
    const counts = {};
    for (const h of scanText(f === "package.json" ? scriptLines(text) : text)) counts[h.label] = (counts[h.label] ?? 0) + 1;
    if (Object.keys(counts).length) out[f] = counts;
  }
  return out;
}
