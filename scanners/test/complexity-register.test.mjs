import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const SCANNER = resolve(import.meta.dirname, "..", "src", "graphscan.py");

test("graphscan --register gives a new module its lowest legal echelon, drops an orphan and leaves the gate clean", () => {
  const dir = mkdtempSync(join(tmpdir(), "graphscan-register-"));
  try {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "x.sh"), "x_run() { :; }\n");
    writeFileSync(join(dir, "bin", "y.sh"), 'source "$SCRIPT_DIR/x.sh"\ny_run() { x_run; }\n');
    writeFileSync(join(dir, "bin", "z.sh"), "z_run() { :; }\n");
    writeFileSync(join(dir, ".complexity-echelons.json"), JSON.stringify({ echelons: { x: 40, ghost: 9 } }));
    const run = spawnSync("python3", [SCANNER, dir, "--register"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /registered y at echelon 40/);
    assert.match(run.stdout, /registered z at echelon 0/);
    assert.match(run.stdout, /dropped orphan echelon ghost/);
    const manifest = JSON.parse(readFileSync(join(dir, ".complexity-echelons.json"), "utf8")).echelons;
    assert.deepEqual(manifest, { x: 40, y: 40, z: 0 });
    const gate = spawnSync("python3", [SCANNER, dir, "--gate"], { encoding: "utf8", env: { ...process.env, VERIFY_BASE: "" } });
    assert.doesNotMatch(gate.stdout, /^FINDING no echelon|orphan echelon/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
