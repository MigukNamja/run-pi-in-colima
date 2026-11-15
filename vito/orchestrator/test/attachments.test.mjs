import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { ATTACHMENTS_SANDBOX_PATH, AttachmentError, attachmentMounts, attachmentsPreamble, mediaTypeFor, safeAttachmentName, uniqueName } from "../src/attachments.mjs";
import { tempDir } from "./attachments-fixture.mjs";

test("safeAttachmentName keeps the basename only, separators and .. stripped", () => {
  assert.equal(safeAttachmentName("../x"), "x");
  assert.equal(safeAttachmentName("a/b.txt"), "b.txt");
  assert.equal(safeAttachmentName("a\\b.txt"), "b.txt");
  assert.equal(safeAttachmentName("a/b/../c.txt"), "c.txt");
  assert.equal(safeAttachmentName("trailing/"), "trailing");
  assert.equal(safeAttachmentName("with space.png"), "with space.png");
  assert.equal(safeAttachmentName("café-报告.md"), "café-报告.md");
  for (const bad of ["..", ".", "a/..", "", "/", "//"]) {
    assert.throws(() => safeAttachmentName(bad), AttachmentError, `'${bad}' must refuse`);
  }
});

test("uniqueName disambiguates collisions, never overwrites, keeps the extension", () => {
  assert.equal(uniqueName("a.png", new Set()), "a.png");
  assert.equal(uniqueName("a.png", new Set(["a.png"])), "a-2.png");
  assert.equal(uniqueName("a.png", new Set(["a.png", "a-2.png"])), "a-3.png");
  assert.equal(uniqueName("noext", new Set(["noext"])), "noext-2");
  assert.equal(uniqueName("archive.tar.gz", new Set(["archive.tar.gz"])), "archive.tar-2.gz");
  assert.equal(uniqueName(".hidden", new Set([".hidden"])), ".hidden-2");
});

test("mediaTypeFor maps the common extensions and leaves the rest unset", () => {
  assert.equal(mediaTypeFor("a.png"), "image/png");
  assert.equal(mediaTypeFor("A.JPG"), "image/jpeg");
  assert.equal(mediaTypeFor("b.pdf"), "application/pdf");
  assert.equal(mediaTypeFor("c.weird"), null);
  assert.equal(mediaTypeFor("noext"), null);
});

test("attachmentMounts: one read-only mount at the sandbox path, parent never mounted", () => {
  assert.deepEqual(attachmentMounts(null), []);
  assert.deepEqual(attachmentMounts("/definitely-missing"), []);
  const dir = tempDir("vito-att-mount-");
  try {
    assert.deepEqual(attachmentMounts(dir), [{ hostPath: dir, sandboxPath: ATTACHMENTS_SANDBOX_PATH, readonly: true }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the preamble lists the in-sandbox paths, from the same constant as the mount, only when attachments exist", () => {
  assert.equal(attachmentsPreamble([]), "");
  assert.equal(attachmentsPreamble(null), "");
  assert.equal(attachmentsPreamble(undefined), "");
  const preamble = attachmentsPreamble([
    { name: "a.png", bytes: 1 },
    { name: "b c.pdf", bytes: 2 },
  ]);
  assert.ok(preamble.startsWith(`The files attached to this task are mounted read-only at ${ATTACHMENTS_SANDBOX_PATH}:\n`));
  assert.ok(preamble.includes(`- ${ATTACHMENTS_SANDBOX_PATH}/a.png\n`));
  assert.ok(preamble.includes(`- ${ATTACHMENTS_SANDBOX_PATH}/b c.pdf\n`));
  assert.ok(preamble.endsWith("\n\n"), "the task follows after a blank line");
});
