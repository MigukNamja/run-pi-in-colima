import { spawnSync } from "node:child_process";
import { UnparsableError } from "./lexcore.mjs";
import { assertBalanced, extractBlocks } from "./blocks.mjs";
import { maskJs } from "./mask.mjs";
import { loadTable, requireFields, readHeadFile, classifyBlock, VETTED_PATH, ALLOWLIST_PATH } from "./tables.mjs";

const DIFF_GIT_RE = /^diff --git (?:"a\/(.+)"|a\/(.+)) (?:"b\/(.+)"|b\/(.+))$/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function sectionAt(line) {
  const m = line.match(DIFF_GIT_RE);
  if (!m) return null;
  return { path: m[3] ?? m[4], hunks: [], deleted: false };
}

function hunkAt(line) {
  const m = line.match(HUNK_HEADER_RE);
  if (!m) return null;
  return { c: Number(m[1]), d: m[2] === undefined ? 1 : Number(m[2]) };
}

export function parseHunks(diffText) {
  const files = new Map();
  let current = null;
  for (const line of diffText.split("\n")) {
    const section = sectionAt(line);
    if (section) {
      current = section;
      files.set(section.path, current);
      continue;
    }
    if (current && line.startsWith("+++ ")) {
      if (line === "+++ /dev/null") current.deleted = true;
      continue;
    }
    const hunk = hunkAt(line);
    if (hunk) {
      if (!current) throw new Error(`hunk header outside a diff --git section: ${line}`);
      current.hunks.push(hunk);
      continue;
    }
    if (/^@@ /.test(line)) throw new Error(`unparsable hunk header: ${line}`);
  }
  return files;
}

export function blockInScope(block, hunks) {
  return hunks.some(({ c, d }) => {
    if (d === 0) return block.startLine <= c && c <= block.endLine;
    return block.startLine <= c + d - 1 && c <= block.endLine;
  });
}

function gitOrDie(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

function loadTables() {
  return {
    vetted: requireFields(loadTable(VETTED_PATH), VETTED_PATH, ["file", "name", "sha256", "because"]),
    allowlist: requireFields(loadTable(ALLOWLIST_PATH), ALLOWLIST_PATH, ["hash", "because"]),
  };
}

function changedTestFiles(base, head) {
  gitOrDie(["rev-parse", "--verify", `${base}^{commit}`]);
  const headSha = gitOrDie(["rev-parse", "--verify", `${head}^{commit}`]).trim();
  const diffText = gitOrDie(["diff", "-U0", "--no-color", "-M", `${base}..${head}`]);
  const files = [...parseHunks(diffText).values()];
  return { headSha, files: files.filter((f) => f.path.endsWith(".test.mjs") && f.hunks.length > 0 && !f.deleted) };
}

function scanFile(file, headSha, tables, into) {
  const fileText = readHeadFile(headSha, file.path);
  const masked = maskJs(fileText);
  let blocks;
  try {
    assertBalanced(masked);
    blocks = extractBlocks(masked, fileText);
  } catch (e) {
    if (!(e instanceof UnparsableError)) throw e;
    into.unparsable.push({ file: file.path, line: e.line, why: e.message });
    return 0;
  }
  const inScope = blocks.filter((b) => blockInScope(b, file.hunks));
  for (const block of inScope) {
    const v = classifyBlock(block, fileText, masked, tables.vetted, tables.allowlist);
    if (v.verdict === "flagged") {
      into.flagged.push({ file: file.path, line: block.startLine, title: block.title, reason: v.reason });
    }
  }
  return inScope.length;
}

function reportVerdicts({ scanned, flagged, unparsable, fileCount }, out) {
  for (const u of unparsable) {
    out.write(`assertions: UNPARSABLE ${u.file}:${u.line} — ${u.why}\n`);
  }
  for (const f of flagged) {
    out.write(`assertions: REFUSED ${f.file}:${f.line} — "${f.title}"\n`);
    out.write(`  ${f.reason}\n`);
    out.write(`  satisfy the floor with an assertion call (assert.ok(…)/expect(…)/t.assert), a same-file helper whose body asserts, a vetted-helper entry (${VETTED_PATH}), or an allowlist entry (${ALLOWLIST_PATH})\n`);
  }
  if (unparsable.length > 0 || flagged.length > 0) {
    out.write(`assertions: ${flagged.length} flagged block(s), ${unparsable.length} unparsable file(s)\n`);
    return 1;
  }
  out.write(`assertions: ${scanned} in-scope block(s) across ${fileCount} changed test file(s), no flagged block\n`);
  return 0;
}

export function run({ base, head = "HEAD", out = process.stdout }) {
  const { headSha, files } = changedTestFiles(base, head);
  const tables = loadTables();
  const into = { scanned: 0, flagged: [], unparsable: [] };
  for (const file of files) into.scanned += scanFile(file, headSha, tables, into);
  return reportVerdicts({ ...into, fileCount: files.length }, out);
}
