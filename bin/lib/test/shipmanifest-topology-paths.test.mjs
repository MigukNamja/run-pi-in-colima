import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, provision, runShipStep, sourceTree, STAMP } from "../../../harness/lib/shiptopo.mjs";

test("the decision does not depend on the cwd the installer was started from", () => {
  const src = sourceTree();
  const elsewhere = mkdtempSync(join(tmpdir(), "shiptopo-cwd-"));
  try {
    const r = runShipStep({ cwd: elsewhere, target: src, srcDir: join(src, "bin"), calls: provision });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(src, STAMP)));
  } finally { rmSync(src, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); }
});

test("a symlinked or relative source directory resolves to the same physical root", () => {
  const src = sourceTree();
  const links = mkdtempSync(join(tmpdir(), "shiptopo-link-"));
  try {
    const linkRoot = join(links, "root-link");
    symlinkSync(realpathSync(src), linkRoot);
    let r = runShipStep({ cwd: links, target: src, srcDir: join(linkRoot, "bin"), calls: provision });
    assert.equal(r.status, 0, `symlinked SRC_DIR, real target: ${r.stderr}`);
    r = runShipStep({ cwd: links, target: linkRoot, srcDir: join(src, "bin"), calls: provision });
    assert.equal(r.status, 0, `real SRC_DIR, symlinked target: ${r.stderr}`);
    r = runShipStep({ cwd: src, target: ".", srcDir: "bin", calls: provision });
    assert.equal(r.status, 0, `relative SRC_DIR: ${r.stderr}`);
    r = runShipStep({ cwd: src, target: "bin/..", srcDir: "bin/lib/..", calls: provision });
    assert.equal(r.status, 0, `dotdot SRC_DIR: ${r.stderr}`);
    assert.ok(!existsSync(join(src, STAMP)));
  } finally { rmSync(src, { recursive: true, force: true }); rmSync(links, { recursive: true, force: true }); }
});

test("an unresolvable source refuses instead of guessing a topology", () => {
  const con = consumer();
  try {
    const r = runShipStep({ cwd: con, srcDir: join(con, "nowhere"), calls: ["shipmanifest_required \"$PWD\""] });
    assert.notEqual(r.status, 0);
  } finally { rmSync(con, { recursive: true, force: true }); }
});
