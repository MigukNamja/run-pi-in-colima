import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { HEX_A, STAMP, STALE, consumer, provision, launchers, runShipStep, sourceTree } from "../../../harness/lib/shiptopo.mjs";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";

test("shipmanifestlib: first self-host run on a fresh clone exits 0 and leaves no generated stamp file", () => {
  const src = sourceTree();
  try {
    const r = runShipStep({ cwd: src, srcDir: join(src, "bin"), calls: provision });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(src, STAMP)));
  } finally { rmSync(src, { recursive: true, force: true }); }
});

test("self-host run with a stale pre-#691 stamp file removes it; verify alone refuses it naming the topology", () => {
  const src = sourceTree();
  try {
    writeFileSync(join(src, STAMP), STALE);
    const refuse = runShipStep({ cwd: src, srcDir: join(src, "bin"), calls: ["shipmanifest_verify"] });
    assert.notEqual(refuse.status, 0);
    assert.match(refuse.stderr, /generated stamp file absent; topology: source tree/);
    const r = runShipStep({ cwd: src, srcDir: join(src, "bin"), calls: provision });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(join(src, STAMP)));
    assert.match(r.stdout, /removed stale bin\/lib\/image\/pimirrorlib\/stampvalues\.sh/);
  } finally { rmSync(src, { recursive: true, force: true }); }
});

test("a tracked stamp file in the source tree is refused, never deleted", () => {
  const src = sourceTree();
  try {
    writeFileSync(join(src, STAMP), STALE);
    spawnSync("git", ["add", "-f", STAMP], { cwd: src });
    const r = runShipStep({ cwd: src, srcDir: join(src, "bin"), calls: ["shipmanifest_ship \"$SCRIPT_DIR\""] });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /is tracked in the source tree/);
    assert.ok(existsSync(join(src, STAMP)));
  } finally { rmSync(src, { recursive: true, force: true }); }
});

test("a fresh consumer install ships the file with live values and verify passes", () => {
  const src = sourceTree();
  const con = consumer();
  try {
    const r = runShipStep({ cwd: src, target: con, srcDir: join(src, "bin"), calls: provision });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(con, STAMP), "utf8"), /^PIMIRROR_TPL_SHA_DOCKERFILE="[0-9a-f]{64}"\nPIMIRROR_TPL_SHA_DOCKERFILE_AFK="[0-9a-f]{64}"\n$/);
  } finally { rmSync(src, { recursive: true, force: true }); rmSync(con, { recursive: true, force: true }); }
});

test("an upgrade consumer: a missing, partial or stale stamp file fails verify naming the predicate and topology", () => {
  const src = sourceTree();
  const con = consumer();
  try {
    const srcDir = join(src, "bin");
    assert.equal(runShipStep({ cwd: src, target: con, srcDir, calls: ["shipmanifest_ship \"$SCRIPT_DIR\"", launchers] }).status, 0);
    const verify = () => runShipStep({ cwd: src, target: con, srcDir, calls: ["shipmanifest_verify"] });
    assert.equal(verify().status, 0);

    writeFileSync(join(con, STAMP), STALE);
    let r = verify();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /stale against the installer's templates \(predicate: stamp values equal the live derivation; topology: consumer\)/);

    writeFileSync(join(con, STAMP), `PIMIRROR_TPL_SHA_DOCKERFILE="${HEX_A}"\n`);
    r = verify();
    assert.match(r.stderr, /not two valid 64-hex stamp values \(predicate: stamp values valid; topology: consumer\)/);

    rmSync(join(con, STAMP));
    r = verify();
    assert.match(r.stderr, /stampvalues\.sh missing after the run \(predicate: generated stamp file exists; topology: consumer\)/);
  } finally { rmSync(src, { recursive: true, force: true }); rmSync(con, { recursive: true, force: true }); }
});
