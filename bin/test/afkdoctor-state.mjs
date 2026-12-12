/**
 * Scheduler-state fixtures for the afkdoctor family: the launchd plist +
 * launchctl-list pair, the crontab, the wire pin, the verdict cache and the
 * zshrc hook block, plus the seeded-log mtime helper and escRe.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function plistFor(dir, label) {
  const la = join(dir, "home", "Library", "LaunchAgents");
  mkdirSync(la, { recursive: true });
  const p = join(la, `${label}.plist`);
  writeFileSync(p, `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${join(dir, "bin", "afk.sh")}</string></array></dict></plist>\n`);
  return p;
}

export function launchctlLists(dir, labels) {
  writeFileSync(join(dir, "launchctl-list.txt"), labels.map((l) => `-\t0\t${l}`).join("\n") + (labels.length ? "\n" : ""));
}

export function seedCrontab(dir, lines) {
  writeFileSync(join(dir, "crontab.txt"), lines.length ? lines.join("\n") + "\n" : "");
}

export const PIN = (dir) => join(dir, ".sandcastle", "afk-scheduler.pin");
export const CACHE = (dir) => join(dir, ".sandcastle", "logs", "afk-doctor.line");
export const ZSHRC = (dir) => join(dir, "home", ".zshrc");
export const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function presentAt(dir, label = "com.zeta.afk-queue") {
  plistFor(dir, label);
  launchctlLists(dir, [label]);
}

export function writePin(dir, content) {
  writeFileSync(PIN(dir), content);
  chmodSync(PIN(dir), 0o600);
}

export function seedCache(dir, { line = "AFK queue OK — seeded · preflight passes | last log 1m", age = 0 } = {}) {
  mkdirSync(join(dir, ".sandcastle", "logs"), { recursive: true });
  writeFileSync(CACHE(dir), `state=OK\nts=${Math.floor(Date.now() / 1000) - age}\nline=${line}\n`);
}

export function touchLog(dir, name, ageSec) {
  const logs = join(dir, ".sandcastle", "logs");
  mkdirSync(logs, { recursive: true });
  const p = join(logs, name);
  writeFileSync(p, "log line\n");
  const t = new Date((Math.floor(Date.now() / 1000) - ageSec) * 1000);
  utimesSync(p, t, t);
}
