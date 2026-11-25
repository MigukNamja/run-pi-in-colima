import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CezarLaunchError, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE } from "./cezarlaunch-shared.mjs";

export function keychainReader(exec = execFileSync) {
  return () => exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export function resolveKey(readKey) {
  let key;
  try {
    key = readKey();
  } catch {
    throw new CezarLaunchError("macOS Keychain unavailable: refusing to launch (no file-backed key fallback)");
  }
  if (typeof key !== "string" || key.trim() === "") throw new CezarLaunchError("macOS Keychain holds no data key: refusing to launch");
  return key.trim();
}

export async function withKeyFile({ readKey, base = tmpdir(), fs = { mkdtempSync, writeFileSync, chmodSync, rmSync } }, fn) {
  const key = resolveKey(readKey);
  const dir = fs.mkdtempSync(join(base, "vito-key-"));
  fs.chmodSync(dir, 0o700);
  const path = join(dir, "data-key");
  try {
    fs.writeFileSync(path, key, { mode: 0o600 });
    fs.chmodSync(path, 0o600);
    return await fn(path, () => fs.rmSync(dir, { recursive: true, force: true }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
