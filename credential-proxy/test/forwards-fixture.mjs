import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function storeFixture(content) {
  const dir = join(tmpdir(), "forwards-", `t${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  if (content !== undefined) {
    writeFileSync(join(dir, "forwards.env"), content);
    chmodSync(join(dir, "forwards.env"), 0o600);
  }
  return dir;
}

export function captureStderr() {
  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (s, ...a) => (chunks.push(String(s)), true);
  return { restore: () => (process.stderr.write = orig), text: () => chunks.join("") };
}

export function disposeStore(dir) {
  rmSync(dir, { recursive: true, force: true });
}
