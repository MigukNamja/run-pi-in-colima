import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const AWK = resolve(import.meta.dirname, "..", "..", "..", "..", "bin", "lib", "afklog.awk");

export const RULE = "━".repeat(55);

export const banner = (text) => `\n${RULE}\n${text}\n${RULE}\n\n`;

export function decorate(input, { map, select = false, console: consoleMode = false } = {}) {
  assert(typeof input === "string", `decorate ran the log decorator over ${typeof input}, and awk was handed that as its stdin — a non-text input renders an empty log and reads as a clean run`);
  const args = [];
  let mapfile = null;
  if (map) {
    mapfile = join(mkdtempSync(join(tmpdir(), "afklog-map-")), "titles.tsv");
    writeFileSync(mapfile, Object.entries(map).map(([n, t]) => `${n}\t${t}`).join("\n") + "\n");
    args.push("-v", `titlemap=${mapfile}`);
  }
  if (select) args.push("-v", "mode=select");
  if (consoleMode) args.push("-v", "mode=console");
  args.push("-f", AWK);
  const r = spawnSync("awk", args, { input, encoding: "utf8" });
  if (mapfile) rmSync(mapfile, { force: true });
  assert.equal(r.status, 0, r.stderr);
  assert(typeof r.stdout === "string", `the decorator answered ${typeof r.stdout} for a run that exited 0, and the caller compares its bytes`);
  return r.stdout;
}

export const decorateSelect = (input, opts = {}) => decorate(input, { ...opts, select: true });

export const decorateConsole = (input, opts = {}) => decorate(input, { ...opts, console: true });
