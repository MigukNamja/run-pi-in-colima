import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeAttachments } from "../src/cockpit-attachstage.mjs";
import { CockpitCorpusError, loadFixtureTable } from "../src/cockpit-corpus.mjs";

test("decodeAttachments refuses an entry that is not an object", () => {
  assert.deepEqual(decodeAttachments([null], tmpdir()), { error: "each attachment must be an object" });
});

test("decodeAttachments refuses a name longer than 255 characters", () => {
  const entry = { name: "x".repeat(256), mediaType: "text/plain", data: "aGk=" };
  assert.deepEqual(decodeAttachments([entry], tmpdir()), { error: "attachment name must be a string of at most 255 characters" });
});

test("decodeAttachments stages an entry without a usable name under a generated name", () => {
  const dir = mkdtempSync(join(tmpdir(), "attach-stage-"));
  const result = decodeAttachments([{ name: "", mediaType: "text/plain", data: "aGk=" }], dir);
  assert.equal(result.error, undefined);
  assert.equal(result.paths.length, 1);
  assert.match(result.paths[0], /attachment-1\.txt$/);
  assert.equal(readFileSync(result.paths[0], "utf8"), "hi");
});

test("decodeAttachments de-duplicates a repeated staging name", () => {
  const dir = mkdtempSync(join(tmpdir(), "attach-collide-"));
  const entry = { name: "a.txt", mediaType: "text/plain", data: "aGk=" };
  const result = decodeAttachments([entry, { ...entry }], dir);
  assert.equal(result.paths.length, 2);
  assert.match(result.paths[0], /a\.txt$/);
  assert.match(result.paths[1], /a-2\.txt$/);
});

test("loadFixtureTable refuses an index without a fixtures array", () => {
  const dir = mkdtempSync(join(tmpdir(), "corpus-empty-"));
  writeFileSync(join(dir, "index.json"), "{}");
  assert.throws(() => loadFixtureTable(dir), (e) => e instanceof CockpitCorpusError && /fixtures\[\]/.test(e.message));
});
