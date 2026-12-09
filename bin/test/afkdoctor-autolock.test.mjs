import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ID = "auto-1";
const NOW = new Date();
const ago = (s) => new Date(NOW - s * 1000).toISOString();

function fixture({ interval = 300, log, locks = {}, enabled = true }) {
  const dir = mkdtempSync(join(tmpdir(), "autolock-"));
  writeFileSync(join(dir, "automations.json"), JSON.stringify({ automations: [{ id: ID, name: "ticket poller", enabled, intervalSeconds: interval }] }));
  if (log !== undefined) writeFileSync(join(dir, "automation-log.ndjson"), log.map((e) => JSON.stringify({ automationId: ID, ...e })).join("\n") + "\n");
  for (const [name, body] of Object.entries(locks)) writeFileSync(join(dir, name), body);
  return dir;
}
const check = (dir) => spawnSync("bash", ["bin/afk-doctor.sh", "check", "automation-lock", "--state-dir", dir], { cwd: ROOT, encoding: "utf8" });
const skip = (s, reason = "automation polling lease is held by another process") => ({ ts: ago(s), result: "skipped", reason });
const lock = (pid, s) => JSON.stringify({ pid, startedAt: ago(s) });

function scenario(name, opts, rc, pattern) {
  test(`#1717: ${name}`, () => {
    const dir = fixture(opts);
    try {
      const r = check(dir);
      assert.equal(r.status, rc, r.stdout + r.stderr);
      assert.match(r.stdout.trim(), pattern);
      assert.equal(r.stdout.trim().split("\n").length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

scenario("healthy: a recent real poll is OK", { log: [{ ts: ago(60), result: "no-match" }] }, 0, /^OK$/);
scenario("quiet but not wedged: an old poll with no skips is OK", { log: [{ ts: ago(7200), result: "no-match" }] }, 0, /^OK$/);
scenario("old poll with only older skips is OK", { log: [skip(9000), { ts: ago(7200), result: "no-match" }] }, 0, /^OK$/);
scenario("stale poll lock with skips is WEDGED", { log: [{ ts: ago(7200), result: "no-match" }, skip(3600), skip(600)], locks: { "automation-poll.lock": lock(4242, 7000) } }, 1, /^WEDGED: ticket poller — lock automation-poll\.lock pid 4242 started \S+ \(age \d+s\), last real poll \S+; remedy: confirm no other cockpit uses .*remove the stale lock/);
scenario("mutation-lock wedge names the mutation lock", { log: [{ ts: ago(7200), result: "no-match" }, skip(600, "automation mutation lock is held; lease is held")], locks: { "automation-mutation.lock": lock(77, 5000), "automation-poll.lock": lock(5, 100) } }, 1, /^WEDGED: .*lock automation-mutation\.lock pid 77 /);
scenario("malformed lock still reports WEDGED with unknowns", { log: [{ ts: ago(7200), result: "no-match" }, skip(600)], locks: { "automation-poll.lock": "not json" } }, 1, /^WEDGED: .*pid unknown started unknown/);
scenario("missing log is UNKNOWN, exit 0", {}, 0, /^UNKNOWN/);
scenario("disabled automation is never wedged", { enabled: false, log: [{ ts: ago(7200), result: "no-match" }, skip(600)] }, 0, /^OK$/);

test("#1717: an absent state dir is UNKNOWN, exit 0", () => {
  const r = check(join(tmpdir(), "autolock-no-such-dir"));
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^UNKNOWN/);
});

test("#1717: the check never removes the lock", () => {
  const dir = fixture({ log: [{ ts: ago(7200), result: "no-match" }, skip(600)], locks: { "automation-poll.lock": lock(1, 7000) } });
  try {
    check(dir);
    assert.ok(existsSync(join(dir, "automation-poll.lock")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
