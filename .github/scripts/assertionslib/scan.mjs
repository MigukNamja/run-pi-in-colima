import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { UnparsableError } from "./lexcore.mjs";
import { assertBalanced, extractBlocks } from "./blocks.mjs";
import { maskJs } from "./mask.mjs";
import { loadTable, requireFields, readHeadFile, classifyBlock, VETTED_PATH, ALLOWLIST_PATH } from "./tables.mjs";

const DIFF_GIT_RE = /^diff --git (?:"a\/(.+)"|a\/(.+)) (?:"b\/(.+)"|b\/(.+))$/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function sectionAt(line) {
  assert(typeof line === "string", `sectionAt reads one line of git's diff and was handed ${typeof line}; parseHunks splits the diff on newlines, so every line it sees is a string`);
  const m = line.match(DIFF_GIT_RE);
  if (!m) return null;
  const section = { path: m[3] ?? m[4], hunks: [], deleted: false };
  assert(typeof section.path === "string" && section.path !== "", `the section header ${JSON.stringify(line)} names ${JSON.stringify(section.path)} as its file; parseHunks keys every changed file by that name and changedTestFiles reads the blob at it`);
  return section;
}

function hunkAt(line) {
  assert(typeof line === "string", `hunkAt reads one line of git's diff and was handed ${typeof line}`);
  const m = line.match(HUNK_HEADER_RE);
  if (!m) return null;
  const hunk = { c: Number(m[1]), d: m[2] === undefined ? 1 : Number(m[2]) };
  assert(Number.isInteger(hunk.c) && Number.isInteger(hunk.d) && hunk.d >= 0 && (hunk.c >= 1 || (hunk.c === 0 && hunk.d === 0)), `the hunk header ${JSON.stringify(line)} reads as start ${hunk.c} over ${hunk.d} line(s); blockInScope compares both against a block's line in the file at head, and a start below 1 that is not the +0,0 of a deletion-only hunk compares false against every block, which quietly puts the block out of scope — a deletion-only hunk removes lines that hold no position in the head file at all, so anchoring it at 0 and letting it match no block is the honest reading, while a start of 0 carrying lines is a header this scanner cannot make sense of`);
  return hunk;
}

export function parseHunks(diffText) {
  assert(typeof diffText === "string", `parseHunks reads the diff git wrote and was handed ${typeof diffText}; its caller passes gitOrDie's stdout`);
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
  assert([...files.values()].every((f) => typeof f.path === "string" && Array.isArray(f.hunks)), `parseHunks collected ${files.size} file(s), one of which carries no path or no hunks array; changedTestFiles filters on both and a missing one drops the file from the scan`);
  return files;
}

export function blockInScope(block, hunks) {
  assert(Array.isArray(hunks) && Number.isInteger(block?.startLine) && Number.isInteger(block?.endLine), `blockInScope asks whether any of ${hunks === undefined ? "no hunks at all" : hunks.length} hunk(s) touch the block on lines ${block?.startLine}..${block?.endLine}; a block whose lines are not integers matches no hunk and is skipped without a word`);
  assert(block.endLine >= block.startLine, `the block runs from line ${block.startLine} to ${block.endLine}, which is backwards; every hunk range test below compares against both ends`);
  return hunks.some(({ c, d }) => {
    if (d === 0) return block.startLine <= c && c <= block.endLine;
    return block.startLine <= c + d - 1 && c <= block.endLine;
  });
}

function gitOrDie(args) {
  assert(Array.isArray(args) && args.length > 0, `gitOrDie runs git with ${JSON.stringify(args)}; an empty argv runs git with no arguments, which prints its usage and exits non-zero, reported here as a failure of an unnamed command`);
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  assert(typeof r.stdout === "string", `git ${args.join(" ")} exited 0 with ${typeof r.stdout} in hand; changedTestFiles trims the revision out of it and parses the diff out of it, and either read throws far from here`);
  return r.stdout;
}

function changedTestFiles(base, head) {
  gitOrDie(["rev-parse", "--verify", `${base}^{commit}`]);
  const headSha = gitOrDie(["rev-parse", "--verify", `${head}^{commit}`]).trim();
  const diffText = gitOrDie(["diff", "-U0", "--no-color", "-M", `${base}...${head}`]);
  assert(diffText === "" || diffText.includes("diff --git "), `git diff ${base}...${head} wrote ${diffText.length} characters with no "diff --git" line in them; parseHunks keys every file by that line, so a diff it cannot read yields no files and the run reports a clean scan of zero files`);
  const files = [...parseHunks(diffText).values()];
  assert(/^[0-9a-f]{40}$/.test(headSha) || /^[0-9a-f]{64}$/.test(headSha), `rev-parse verified ${head} as ${JSON.stringify(headSha)}; scanFile reads every changed file's blob at ${headSha}:<path>, and a value that is not a sha reads a different object for each file`);
  return { headSha, files: files.filter((f) => f.path.endsWith(".test.mjs") && f.hunks.length > 0 && !f.deleted) };
}

function scanFile(file, headSha, tables, into) {
  assert(typeof file?.path === "string" && file.path !== "", `scanFile reads the blob at ${headSha}:${file?.path} and pushes its verdicts into the accumulators scanChangedTests reports from; an empty path is a different git object — the index — not the file the diff named`);
  assert(Array.isArray(into?.flagged) && Array.isArray(into?.unparsable), `scanFile pushes what it finds into ${JSON.stringify(into === undefined ? "nothing" : Object.keys(into))}; scanChangedTests reports the counts of those two arrays, and a push into a missing one throws away the verdict`);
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
    const v = classifyBlock(block, { fileText, masked }, tables.vetted, tables.allowlist);
    if (v.verdict === "flagged") {
      into.flagged.push({ file: file.path, line: block.startLine, title: block.title, reason: v.reason });
    }
  }
  return inScope.length;
}

function reportVerdicts({ scanned, flagged, unparsable, fileCount }, out) {
  assert(Array.isArray(flagged) && Array.isArray(unparsable), `reportVerdicts turns the scan's ${JSON.stringify({ flagged: flagged === undefined ? typeof flagged : flagged.length, unparsable: unparsable === undefined ? typeof unparsable : unparsable.length })} into the lines the run prints; a non-array reads as nothing found and the run ends green with no verdict`);
  assert(Number.isInteger(scanned) && Number.isInteger(fileCount), `the closing line counts ${scanned} block(s) over ${fileCount} file(s); a count that is not an integer prints as NaN in the verdict that says the run was clean`);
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

export function scanChangedTests({ base, head = "HEAD", out = process.stdout, root = process.cwd() }) {
  assert(typeof root === "string" && root !== "", `scanChangedTests reads the vetted and allowlist tables under ${JSON.stringify(root)}, and an empty root would read them out of whatever checkout this process happens to sit in`);
  assert(typeof base === "string" && base !== "" && typeof head === "string" && head !== "", `scanChangedTests scans ${JSON.stringify(base)}..${JSON.stringify(head)}; an empty half of that range is a different git object, and the scan would judge the wrong side of it`);
  const tables = {
    vetted: requireFields(loadTable(root, VETTED_PATH), VETTED_PATH, ["file", "name", "sha256", "because"]),
    allowlist: requireFields(loadTable(root, ALLOWLIST_PATH), ALLOWLIST_PATH, ["hash", "because"]),
  };
  const { headSha, files } = changedTestFiles(base, head);
  const into = { scanned: 0, flagged: [], unparsable: [] };
  for (const file of files) into.scanned += scanFile(file, headSha, tables, into);
  const code = reportVerdicts({ ...into, fileCount: files.length }, out);
  assert(code === 0 || code === 1, `the scan returned ${code} as its verdict; the CLI hands that number to the process as its exit status, and anything else reads as a signal or a crash`);
  return code;
}
