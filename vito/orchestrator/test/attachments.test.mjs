import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ATTACHMENTS_SANDBOX_PATH,
  AttachmentError,
  attachmentMounts,
  attachmentsPreamble,
  mediaTypeFor,
  safeAttachmentName,
  stageAttachments,
  uniqueName,
} from "../src/attachments.mjs";

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function sourceFile(dir, name, content = "bytes\n") {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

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

test("staging copies bytes as regular files and lists them on the manifest", () => {
  const runsDir = tempDir("vito-att-runs-");
  const sources = tempDir("vito-att-src-");
  try {
    const manifest = stageAttachments(runsDir, "run1", [
      sourceFile(sources, "picture.png", "png-bytes"),
      sourceFile(sources, "notes.pdf"),
      sourceFile(sources, "empty.bin", ""),
    ]);
    const dir = join(runsDir, "run1", "attachments");
    assert.deepEqual(manifest, [
      { name: "picture.png", bytes: 9, mediaType: "image/png" },
      { name: "notes.pdf", bytes: 6, mediaType: "application/pdf" },
      { name: "empty.bin", bytes: 0 },
    ]);
    assert.equal(readFileSync(join(dir, "picture.png"), "utf8"), "png-bytes");
    assert.equal(readFileSync(join(dir, "notes.pdf"), "utf8"), "bytes\n");
    assert.equal(statSync(join(dir, "picture.png")).isFile(), true, "staged bytes are regular files");
    assert.equal(existsSync(join(dir, "empty.bin")), true, "a zero-byte attachment stages");
    assert.equal(statSync(join(dir, "empty.bin")).size, 0);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(sources, { recursive: true, force: true });
  }
});

test("two sources with one basename stage side by side, spaces and unicode preserved", () => {
  const runsDir = tempDir("vito-att-runs-");
  const sources = tempDir("vito-att-src-");
  try {
    mkdirSync(join(sources, "sub"));
    const first = sourceFile(sources, "dup.txt", "first\n");
    const second = sourceFile(join(sources, "sub"), "dup.txt", "second\n");
    const manifest = stageAttachments(runsDir, "run2", [first, second]);
    assert.deepEqual(manifest.map((m) => m.name), ["dup.txt", "dup-2.txt"]);
    const dir = join(runsDir, "run2", "attachments");
    assert.equal(readFileSync(join(dir, "dup.txt"), "utf8"), "first\n");
    assert.equal(readFileSync(join(dir, "dup-2.txt"), "utf8"), "second\n");
    const unicode = sourceFile(sources, "café-报告.md", "ú\n");
    const spaced = sourceFile(sources, "my notes.txt", "s\n");
    const manifest2 = stageAttachments(runsDir, "run3", [unicode, spaced]);
    assert.deepEqual(manifest2.map((m) => m.name), ["café-报告.md", "my notes.txt"]);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(sources, { recursive: true, force: true });
  }
});

test("a missing or unreadable source refuses before anything is created", () => {
  const runsDir = tempDir("vito-att-runs-");
  try {
    assert.throws(() => stageAttachments(runsDir, "run3", ["/definitely/missing.png"]), (e) => {
      assert.ok(e instanceof AttachmentError);
      assert.match(e.message, /'\/definitely\/missing.png' is missing or unreadable/);
      return true;
    });
    assert.equal(existsSync(join(runsDir, "run3")), false, "no run folder for a refused source");
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
  }
});

test("a directory source refuses: bytes become a regular file or nothing", () => {
  const runsDir = tempDir("vito-att-runs-");
  const sources = tempDir("vito-att-src-");
  try {
    assert.throws(() => stageAttachments(runsDir, "run4", [sources]), /not a regular file/);
    assert.equal(existsSync(join(runsDir, "run4")), false);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(sources, { recursive: true, force: true });
  }
});

test("size and count limits refuse before anything is created", () => {
  const runsDir = tempDir("vito-att-runs-");
  const sources = tempDir("vito-att-src-");
  try {
    const big = sourceFile(sources, "big.bin", "x".repeat(100));
    assert.throws(() => stageAttachments(runsDir, "run5", [big], { maxFileBytes: 10 }), (e) => {
      assert.match(e.message, /is 100 bytes — over the per-file limit of 10/);
      return true;
    });
    const a = sourceFile(sources, "a.bin", "x".repeat(60));
    const b = sourceFile(sources, "b.bin", "x".repeat(60));
    assert.throws(() => stageAttachments(runsDir, "run6", [a, b], { maxTotalBytes: 100 }), (e) => {
      assert.match(e.message, /total 120 bytes — over the total limit of 100/);
      return true;
    });
    const many = Array.from({ length: 4 }, (_, i) => sourceFile(sources, `m${i}.txt`));
    assert.throws(() => stageAttachments(runsDir, "run7", many, { maxCount: 3 }), (e) => {
      assert.match(e.message, /4 attachments exceed the limit of 3 per run/);
      return true;
    });
    assert.equal(existsSync(join(runsDir, "run5")), false);
    assert.equal(existsSync(join(runsDir, "run6")), false);
    assert.equal(existsSync(join(runsDir, "run7")), false);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(sources, { recursive: true, force: true });
  }
});

test("the manifest never carries the bytes themselves", () => {
  const runsDir = tempDir("vito-att-runs-");
  const sources = tempDir("vito-att-src-");
  try {
    const manifest = stageAttachments(runsDir, "run8", [sourceFile(sources, "secret.txt", "hunter2")]);
    assert.equal(JSON.stringify(manifest).includes("hunter2"), false);
    assert.deepEqual(Object.keys(manifest[0]).sort(), ["bytes", "mediaType", "name"]);
  } finally {
    rmSync(runsDir, { recursive: true, force: true });
    rmSync(sources, { recursive: true, force: true });
  }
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
