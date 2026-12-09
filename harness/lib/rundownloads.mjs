import assert from "node:assert";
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

const DOWNLOADER_RES = DOWNLOADERS.map((d) => d.re);
const DOWNLOADER_LABELS = DOWNLOADERS.map((d) => d.label);

export function scanText(text) {
  assert(typeof text === "string", `scanText needs a string: text=${String(text)}`);
  const hits = [];
  text.split("\n").forEach((line, i) => {
    if (/^\s*(?:printf|echo|die|warn|info)\b/.test(line)) return;
    DOWNLOADER_RES.forEach((re, k) => {
      if (re.test(line)) hits.push({ line: i + 1, label: DOWNLOADER_LABELS[k], text: line.trim() });
    });
  });
  assert(Array.isArray(hits), `scanText returns an array: hits=${String(hits)}`);
  return hits;
}

function scriptLines(text) {
  assert(typeof text === "string", `scriptLines needs a string: text=${String(text)}`);
  const lines = Object.values(JSON.parse(text).scripts ?? {}).join("\n");
  assert(typeof lines === "string", `scriptLines returns a string: lines=${String(lines)}`);
  return lines;
}

const UNTRACKED_DIRS = new Set(["worktrees", "logs", "node_modules", "pi-sessions"]);

const MAX_DIRS = 100000;

function splitDir(root, dir) {
  assert(typeof root === "string" && typeof dir === "string", `splitDir needs string root and dir: root=${String(root)}, dir=${String(dir)}`);
  const files = [];
  const subdirs = [];
  for (const e of readdirSync(`${root}/${dir}`, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    const isSub = e.isDirectory() && !UNTRACKED_DIRS.has(e.name);
    if (isSub) subdirs.push(rel);
    else if (!e.isDirectory() && /\.m[jt]s$/.test(e.name)) files.push(rel);
  }
  assert(Array.isArray(files), `splitDir returns file list: files=${String(files)}`);
  return { files, subdirs };
}

function sourceFiles(root, top) {
  assert(typeof root === "string" && typeof top === "string", `sourceFiles needs string root and top: root=${String(root)}, top=${String(top)}`);
  const out = [];
  const stack = [top];
  const visit = (dir) => {
    assert(typeof dir === "string", `visit needs a string dir: dir=${String(dir)}`);
    const found = splitDir(root, dir);
    assert(Array.isArray(found.subdirs), `visit needs subdirs: found=${String(found)}`);
    out.push(...found.files);
    stack.push(...found.subdirs.reverse());
  };
  for (let n = 0; n < MAX_DIRS && stack.length; n++) visit(stack.pop());
  assert(Array.isArray(out), `sourceFiles returns an array: out=${String(out)}`);
  return out;
}

export function runPathFiles(root) {
  assert(typeof root === "string", `runPathFiles needs a string root: root=${String(root)}`);
  const files = [...RUN_PATH, ...RUN_PATH_DIRS.flatMap((d) => sourceFiles(root, d))];
  assert(files.length >= RUN_PATH.length, `runPathFiles keeps the fixed run path: files=${String(files)}`);
  return files;
}

export function scanTree(root, files = runPathFiles(root)) {
  assert(typeof root === "string" && Array.isArray(files), `scanTree needs a string root and an array of files: files=${String(files)}, root=${String(root)}`);
  const out = {};
  const tally = (f) => {
    assert(typeof f === "string", `tally needs a string path: f=${String(f)}`);
    const text = readFileSync(`${root}/${f}`, "utf8");
    const counts = {};
    for (const h of scanText(f === "package.json" ? scriptLines(text) : text)) counts[h.label] = (counts[h.label] ?? 0) + 1;
    if (Object.keys(counts).length) out[f] = counts;
    assert(typeof counts === "object", `tally keeps counts an object: counts=${String(counts)}`);
  };
  files.forEach(tally);
  assert(typeof out === "object", `scanTree returns an object: out=${String(out)}`);
  return out;
}
