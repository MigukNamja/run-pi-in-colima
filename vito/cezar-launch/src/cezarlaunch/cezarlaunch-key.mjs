import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { CezarLaunchError, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE } from "./cezarlaunch-shared.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function keychainAccount({ home, readFile = (p) => readFileSync(p, "utf8") }) {
  let marker;
  try {
    marker = readFile(join(home, ".cezar", "secrets", ".keychain-account"));
  } catch (err) {
    if (err?.code === "ENOENT") return KEYCHAIN_ACCOUNT;
    throw new CezarLaunchError("keychain account marker unreadable: refusing to launch");
  }
  const id = marker.trim();
  if (!UUID.test(id)) throw new CezarLaunchError("invalid keychain account marker: refusing to launch");
  return `${KEYCHAIN_ACCOUNT}:${id}`;
}

export function keychainReader({ home = homedir(), exec = execFileSync, readFile } = {}) {
  return () => {
    const account = keychainAccount({ home, readFile });
    return exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  };
}

export function resolveKey(readKey) {
  let key;
  try {
    key = readKey();
  } catch (err) {
    if (err instanceof CezarLaunchError) throw err;
    throw new CezarLaunchError("macOS Keychain unavailable or item not found: refusing to launch (no file-backed key fallback)");
  }
  if (typeof key !== "string" || key.trim() === "") throw new CezarLaunchError("macOS Keychain holds no data key: refusing to launch");
  const trimmed = key.trim();
  if (Buffer.from(trimmed, "base64").length !== 32) throw new CezarLaunchError("macOS Keychain item is not a 32-byte data key: refusing to launch");
  return trimmed;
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
