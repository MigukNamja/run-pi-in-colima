import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BACK = fileURLToPath(new URL("../src/", import.meta.url));
const FRONT = fileURLToPath(new URL("../../front-end/src/lib/provider-auth-alert.ts", import.meta.url));
const EGRESS = /\bfetch\s*\(|node:https|node:net\b|node:tls|http\.request|https\.request|node:dgram|XMLHttpRequest|new WebSocket/;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

test("the back-end holds no codex-usage-probe or provider-auth module, so no prompt or credential leaves outside the proxy", () => {
  const found = walk(BACK).filter((f) => /codex-usage-probe|provider-auth/.test(f));
  assert.deepEqual(found, []);
});

test("no back-end source opens an outbound connection", () => {
  const hits = walk(BACK)
    .filter((f) => /\.(mjs|ts|js)$/.test(f))
    .filter((f) => EGRESS.test(readFileSync(f, "utf8")));
  assert.deepEqual(hits, []);
});

test("the front-end provider-auth-alert classifier makes no network call", () => {
  assert.doesNotMatch(readFileSync(FRONT, "utf8"), EGRESS);
});
