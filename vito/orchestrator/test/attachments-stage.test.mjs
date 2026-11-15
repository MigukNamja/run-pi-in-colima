import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { AttachmentError, stageAttachments } from "../src/attachments.mjs";
import { sourceFile, tempDir } from "./attachments-fixture.mjs";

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
