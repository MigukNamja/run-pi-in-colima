import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearStaleLeases, leaseRoot } from "../../src/cezarlaunch/cezarlaunch-lease.mjs";

const TOKEN = "11111111-1111-1111-1111-111111111111";
const ID = "a1b2c3d4e5f6";
const FULL = `${ID}${"0".repeat(52)}`;

function home(host, extra = []) {
  const h = mkdtempSync(join(tmpdir(), "lease-"));
  const slot = join(leaseRoot({ home: h }), "interactive");
  mkdirSync(slot, { recursive: true });
  writeFileSync(join(slot, "owner.lock"), JSON.stringify({ host }));
  writeFileSync(join(slot, `owner-record-${TOKEN}.json`), "{}");
  writeFileSync(join(slot, "runtime.json"), "{}");
  for (const n of extra) writeFileSync(join(slot, n), "");
  return { h, slot };
}

test("a lease whose container is gone is cleared, keeping other slot files", () => {
  const { h, slot } = home(ID);
  const lines = [];
  const cleared = clearStaleLeases({ home: h, docker: () => "ffffffffffff0000\n", log: (m) => lines.push(m) });
  assert.deepEqual(cleared, [slot]);
  assert.deepEqual(readdirSync(slot), ["runtime.json"]);
  assert.match(lines[0], /is gone/);
  rmSync(h, { recursive: true });
});

test("a lease whose container still runs is left alone", () => {
  const { h, slot } = home(ID);
  assert.deepEqual(clearStaleLeases({ home: h, docker: () => `${FULL}\n` }), []);
  assert.ok(existsSync(join(slot, "owner.lock")));
  rmSync(h, { recursive: true });
});

test("a lease from a non-container host is left alone", () => {
  const { h, slot } = home("davids-mac.local");
  assert.deepEqual(clearStaleLeases({ home: h, docker: () => "" }), []);
  assert.ok(existsSync(join(slot, "owner.lock")));
  rmSync(h, { recursive: true });
});

test("a failed container query refuses and clears nothing", () => {
  const { h, slot } = home(ID);
  assert.throws(() => clearStaleLeases({ home: h, docker: () => { throw new Error("daemon down"); } }), /cannot tell whether an earlier cockpit still runs/);
  assert.ok(existsSync(join(slot, "owner.lock")));
  rmSync(h, { recursive: true });
});

test("no lease root means no docker call", () => {
  const h = mkdtempSync(join(tmpdir(), "lease-"));
  assert.deepEqual(clearStaleLeases({ home: h, docker: () => { throw new Error("called"); } }), []);
  rmSync(h, { recursive: true });
});
