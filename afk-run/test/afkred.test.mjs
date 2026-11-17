/**
 * Seam: classifyRed (#820) — a session is red only when its gate fails on the tip, fails again on one rerun, and passes on
 * the base, all against one pinned main; every environmental kind, a flake and a red base never read as red.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRed, RED_KINDS } from "../src/afkred.mjs";

const PIN = "a".repeat(40);
const fail = (kind, pinnedMain = PIN) => ({ ok: false, kind, pinnedMain });
const pass = (pinnedMain = PIN) => ({ ok: true, pinnedMain });

test("a green tip is green and needs nothing else", () => {
  assert.equal(classifyRed({ tip: pass() }), "green");
});

test("a red kind on the tip alone asks for the rerun, then for the base", () => {
  assert.equal(classifyRed({ tip: fail("suite") }), "needs-rerun");
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite") }), "needs-base");
});

test("fails on tip, fails on rerun, passes on the base is red", () => {
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite"), base: pass() }), "red");
});

test("a rerun that passes is a flake, never red", () => {
  assert.equal(classifyRed({ tip: fail("suite"), rerun: pass(), base: pass() }), "flaky");
});

test("a base that also fails is inherited, never red", () => {
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite"), base: fail("suite") }), "inherited");
});

test("every red kind can read red", () => {
  for (const kind of RED_KINDS) {
    assert.equal(classifyRed({ tip: fail(kind), rerun: fail(kind), base: pass() }), "red", kind);
  }
});

test("every environmental or unknown kind is environmental on the tip, whatever the rest says", () => {
  for (const kind of ["capture", "plumbing", "preflight", "unknown", "merge", "non-ff", "timeout", "container", "hook", "", undefined, "never-heard-of-it"]) {
    assert.equal(classifyRed({ tip: fail(kind), rerun: fail(kind), base: pass() }), "environmental", String(kind));
  }
});

test("a rerun that fails for an environmental reason is environmental", () => {
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("capture"), base: pass() }), "environmental");
});

test("a base that fails for an environmental reason is environmental, not red", () => {
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite"), base: fail("plumbing") }), "environmental");
});

test("a different pinned main on any result is unpinned, never red", () => {
  const other = "b".repeat(40);
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite"), base: pass(other) }), "unpinned");
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite", other), base: pass() }), "unpinned");
});

test("a result with no pinned main is unpinned", () => {
  assert.equal(classifyRed({ tip: { ok: false, kind: "suite" }, rerun: fail("suite"), base: pass() }), "unpinned");
  assert.equal(classifyRed({ tip: fail("suite"), rerun: fail("suite"), base: { ok: true } }), "unpinned");
});

test("a missing tip result is environmental (fail closed)", () => {
  assert.equal(classifyRed({}), "environmental");
});
