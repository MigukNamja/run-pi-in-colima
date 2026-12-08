/**
 * Dockerfetch family kit — the shared assertions.
 *
 * `assertInstalls` proves a stage's bin holds the served payload's bytes and
 * uvx's symlink; `assertParsedAsPosixSh` proves an extracted fragment parses
 * under sh and, where dash exists, under dash — the image shell.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { spawnBackstopMs } from "../../../../../harness/lib/spawnbackstop.mjs";

export function assertInstalls(fx, which) {
  for (const tool of which) {
    assert.ok(existsSync(join(fx.bin, tool)), `BIN/${tool} must be installed`);
  }
  if (which.includes("uv")) {
    const uvx = join(fx.bin, "uvx");
    assert.ok(existsSync(uvx), "BIN/uvx must be symlinked");
    assert.equal(readlinkSync(uvx), "uv");
  }
  const r = spawnSync("sh", ["-c", which.map((tool) => `"${join(fx.bin, tool)}" || exit 1`).join("\n")], { encoding: "utf8", timeout: spawnBackstopMs() });
  assert.equal(r.status, 0, `every installed tool must be executable: ${r.stderr}`);
  for (const tool of which) {
    assert.match(r.stdout, new RegExp(`${tool}-test-binary`), `BIN/${tool} must be the served payload's bytes`);
  }
}

export function assertParsedAsPosixSh(t, text, name) {
  const tmp = mkdtempSync(join(tmpdir(), "dockerfetch-syntax-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const path = join(tmp, name);
  writeFileSync(path, text);
  const chk = spawnSync("sh", ["-n", path], { encoding: "utf8" });
  assert.equal(chk.status, 0, `sh -n rejected the extracted ${name}:\n${chk.stderr}`);
  const dash = spawnSync("dash", ["-n", path], { encoding: "utf8" });
  if (dash.status !== null) {
    assert.equal(dash.status, 0, `dash -n rejected the extracted ${name}:\n${dash.stderr}`);
  }
}
