import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function sourceFile(dir, name, content = "bytes\n") {
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}
