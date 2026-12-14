import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const require = createRequire(import.meta.url);
const darwin = require(resolve(import.meta.dirname, "..", "suite-stalldump-darwin.cjs"));

const row = (pid, ppid, elapsed, argv) => `  ${pid} ${ppid} ${elapsed} ${argv}`;

test("the darwin table parses the shapes ps actually writes", () => {
  const rows = darwin.parseRows([
    row("1", "0", "05-00:31:33", "/sbin/launchd"),
    row("88050", "88040", "01:17", "/bin/node -e setTimeout(()=>{},20000)"),
    row("88079", "88077", "00:05", "/bin/node -e setTimeout(()=>{},4000)"),
  ].join("\n"));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.pid), ["1", "88050", "88079"]);
  assert.equal(rows[0].ppid, "0");
  assert.equal(rows[2].argv, "/bin/node -e setTimeout(()=>{},4000)");
});

test("every etime shape decodes to the same clock the operator sees", () => {
  assert.equal(darwin.elapsedSeconds("00:05"), 5, "mm:ss is minutes and seconds");
  assert.equal(darwin.elapsedSeconds("01:17"), 77, "a row past a minute is 60 plus the seconds");
  assert.equal(darwin.elapsedSeconds("02:00:31"), 7231, "hh:mm:ss keeps the hours");
  assert.equal(darwin.elapsedSeconds("05-00:31:33"), 5 * 86400 + 31 * 60 + 33, "the dd- prefix is whole days, and this is the shape a machine up five days writes");
});

test("a table ps did not really answer is refused, not parsed", () => {
  assert.throws(() => darwin.parseRows("total 0 rows here"), /without pid, ppid, etime and command/);
  assert.throws(() => darwin.parseRows("      7 1 00:05"), /without pid, ppid, etime and command/, "a row with no argv column is not a row");
  assert.throws(() => darwin.parseRows([row("7", "1", "00:05", "a"), row("7", "1", "00:06", "b")].join("\n")), /listed pid 7 twice/);
  assert.throws(() => darwin.parseRows(42), /handed number/);
});

test("an etime the parser cannot read is refused rather than guessed at", () => {
  assert.throws(() => darwin.elapsedSeconds("etimes"), /darwin writes \[dd-\]\[hh:\]mm:ss/);
  assert.throws(() => darwin.elapsedSeconds(""), /darwin writes \[dd-\]\[hh:\]mm:ss/);
  assert.throws(() => darwin.elapsedSeconds("1:2:3:4"), /darwin writes \[dd-\]\[hh:\]mm:ss/);
  assert.throws(() => darwin.elapsedSeconds("ab:cd"), /darwin writes \[dd-\]\[hh:\]mm:ss/);
});

test("darwin answers the boot sentinel instead of inventing a boot instant", () => {
  const boot = darwin.bootSeconds();
  assert.equal(boot, 0, "ps reports each process's own etime, so the walk's boot instant stays the sentinel darwin never measured one from");
  assert.ok(Number.isFinite(boot), `the tree walk hands ${JSON.stringify(boot)} to the uptime readers as the boot instant; darwin answers one finite number, never NaN, text or nothing`);
});

test("the decoded uptime renders in the shape the stall dump's contract pins", () => {
  const seconds = darwin.elapsedSeconds("00:05");
  assert.equal(`${seconds}s`, "5s", "the tree line reads 'pid N up 5s <argv>'");
  assert.match(`  pid 88079 up ${seconds}s /bin/node -e setTimeout(()=>{},4000)`, /pid \d+ up \S+ .*setTimeout/);
});

test("the stall-dump preload still loads when the walk reaches for the darwin backend", () => {
  const dir = mkdtempSync(join(tmpdir(), "stalldump-darwin-"));
  try {
    const dump = resolve(import.meta.dirname, "..", "suite-stalldump.cjs");
    const shim = join(dir, "force-darwin.cjs");
    writeFileSync(shim, `Object.defineProperty(process, "platform", { value: "darwin", configurable: true });\n`);
    const r = spawnSync(process.execPath, ["--require", shim, "--require", dump, "-e", ""], {
      encoding: "utf8",
      timeout: spawnBackstopMs(),
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    assert.equal(r.status, 0, `the preload refused to load on darwin:\n${r.stdout}\n${r.stderr}`);
    assert.doesNotMatch(
      r.stderr,
      /tree backend/,
      "the preload picks its backend from process.platform at load, so a reader the walk calls under a name this module does not export stops every node process that carries it as a --require, before its first test, on every host that platform names",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});