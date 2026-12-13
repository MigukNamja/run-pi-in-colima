import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";
import { importGaps } from "./captureimports.mjs";

export function entryAbs(entry) {
  assert(entry !== null && typeof entry === "object", `entryAbs was handed ${JSON.stringify(entry)} as the loaded module entry, and it reads entry.url off that value — anything else throws on the property read instead of answering null for a module the capture cannot attribute`);
  assert(typeof entry.url === "string" || entry.url === undefined, `entryAbs was handed the url ${JSON.stringify(entry?.url)} for a module, and it tests that value with startsWith("file://") — a non-string url raises TypeError inside a filter that is meant to answer yes or no`);
  if (!entry.url || !entry.url.startsWith("file://")) return null;
  try { return fileURLToPath(entry.url); } catch { return null; }
}

export function unattributed(abs, excludedSegments) {
  assert(typeof abs === "string" && abs.length > 0, `unattributed was asked about ${JSON.stringify(abs)}, and it splits that path on the separator to look for an excluded segment — an empty path splits to [""] and reads as attributable no matter what the exclusion set holds`);
  assert(typeof excludedSegments?.has === "function", `unattributed was handed ${JSON.stringify(excludedSegments)} as the segments to exclude, and it calls has() on that value — anything else raises inside the attribution filter rather than answering whether the file counts`);
  const segs = abs.split(sep);
  return !segs.some((s) => excludedSegments.has(s)) && !abs.includes(`${sep}node_modules${sep}`);
}

export function sourceText(root, rel) {
  assert(typeof root === "string" && root.length > 0, `sourceText was given ${JSON.stringify(root)} as the tree the measured files live in, and resolve(root, rel) of an empty root lands on the working directory — the capture would read a file from wherever the suite ran instead of from the tree it measured`);
  assert(typeof rel === "string" && rel.length > 0, `sourceText was asked for the source of ${JSON.stringify(rel)} inside the measured tree, and an empty relative path resolves to the root itself — readFileSync then throws EISDIR and the file is reported as unreadable rather than as present`);
  try {
    return readFileSync(resolve(root, rel), "utf8");
  } catch {
    return null;
  }
}

function list(paths, limit = 6) {
  assert(Array.isArray(paths), `list was handed ${JSON.stringify(paths)} as the paths to name in the capture-defect report, and it slices that array — a non-array throws inside the report builder and the run dies before printing why the record is defective`);
  assert(Number.isInteger(limit) && limit > 0, `list was told to show ${JSON.stringify(limit)} of the ${JSON.stringify(paths.length)} paths, and a zero or negative limit shows none of them — the report would name the category of the gap without a single file in it`);
  const shown = paths.slice(0, limit);
  return `${shown.join(", ")}${paths.length > shown.length ? `, +${paths.length - shown.length} more` : ""}`;
}

export function captureGaps({ root, files, rows, noSource, zeroRows, excluded, ext }) {
  assert(Array.isArray(noSource) && Array.isArray(zeroRows), `captureGaps was handed ${JSON.stringify({ noSource: Array.isArray(noSource), zeroRows: Array.isArray(zeroRows) })} as the measured files that are unreadable or carry no lcov row, and both are reported by length and by slice — a non-array makes the report print the wrong count or throw`);
  if (!process.argv.slice(2).includes("--strict")) return 0;
  const { gaps, unsupported } = importGaps({ root, files, rows, excluded, ext });
  assert([gaps, unsupported].every(Array.isArray), `importGaps answered ${JSON.stringify({ gaps: Array.isArray(gaps), unsupported: Array.isArray(unsupported) })} for the capture of ${JSON.stringify(files?.length)} files, and the report names both by length and by slice — a non-array makes the refusal print the wrong count or throw before it reaches stderr`);
  if (unsupported.length > 0) {
    process.stderr.write(
      `v8 coverage: ${unsupported.length} static import target(s) this converter cannot measure, so their rows are not required (diagnostic, never a refusal): ${list(unsupported)}\n`,
    );
  }
  if (noSource.length === 0 && zeroRows.length === 0 && gaps.length === 0) return 0;
  const parts = [`capture-defective: the record cannot prove this run measured the tree — nothing recorded`];
  if (noSource.length > 0) parts.push(`  measured but unreadable in the tree: ${list(noSource, 20)}`);
  if (zeroRows.length > 0) parts.push(`  measured but carrying no lcov row: ${list(zeroRows, 20)}`);
  if (gaps.length > 0) {
    parts.push(`  statically imported by a measured file yet absent from the capture (an import always evaluates): ${list(gaps, 20)}`);
  }
  parts.push(
    `  re-run the capture; a record that drops a file V8 executed would score the landing against a hole, so it is refused as defective, never as dark lines, and no lcov is written`,
  );
  process.stderr.write(`${parts.join("\n")}\n`);
  return 4;
}
