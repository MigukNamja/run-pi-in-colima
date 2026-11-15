import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";
import { importGaps } from "./captureimports.mjs";

export function entryAbs(entry) {
  if (!entry.url || !entry.url.startsWith("file://")) return null;
  try { return fileURLToPath(entry.url); } catch { return null; }
}

export function unattributed(abs, excludedSegments) {
  const segs = abs.split(sep);
  return !segs.some((s) => excludedSegments.has(s)) && !abs.includes(`${sep}node_modules${sep}`);
}

export function sourceText(root, rel) {
  try {
    return readFileSync(resolve(root, rel), "utf8");
  } catch {
    return null;
  }
}

function list(paths, limit = 6) {
  const shown = paths.slice(0, limit);
  return `${shown.join(", ")}${paths.length > shown.length ? `, +${paths.length - shown.length} more` : ""}`;
}

export function captureGaps({ root, files, rows, noSource, zeroRows, excluded, ext }) {
  if (!process.argv.slice(2).includes("--strict")) return 0;
  const { gaps, unsupported } = importGaps({ root, files, rows, excluded, ext });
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
