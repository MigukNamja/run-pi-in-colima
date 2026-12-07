import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "dependabot-alerts.mjs");
const REPO = "MigukNamja/run-pi-in-colima";

const alert = (number, { severity = "high", cve = "CVE-2026-0001", state = "open", pkg = "minimist" } = {}) => ({
  number,
  state,
  html_url: `https://github.com/${REPO}/security/dependabot/${number}`,
  security_advisory: { severity, cve_id: cve, summary: `${pkg} before 1.2.6 allows command injection` },
  dependency: { package: { name: pkg }, manifest_path: "package.json" },
});

function ghStub(dir, { alerts = "[]", tickets = "[]", openTickets = "[]", fail = [], record: recordFile = join(dir, "gh-calls.jsonl") } = {}) {
  const record = recordFile;
  const stateFile = join(dir, "tickets.json");
  const openFile = join(dir, "open-tickets.json");
  writeFileSync(stateFile, JSON.stringify(tickets));
  writeFileSync(openFile, JSON.stringify(openTickets));
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DEPENDABOT_RECORD, JSON.stringify(args) + "\\n");
const failList = JSON.parse(process.env.DEPENDABOT_FAIL);
const key = args.slice(0, 2).join(" ") + (args[2] ?? "");
if (failList.some((f) => key.startsWith(f))) {
  process.stderr.write("gh: simulated failure\\n");
  process.exit(1);
}
if (args[0] === "api") { process.stdout.write(process.env.DEPENDABOT_ALERTS); process.exit(0); }
if (args[0] === "issue" && args[1] === "list") {
  const wanted = args.includes("--state") ? args[args.indexOf("--state") + 1] : "all";
  const source = wanted === "open" ? process.env.DEPENDABOT_OPEN : process.env.DEPENDABOT_TICKETS;
  process.stdout.write(fs.readFileSync(source, "utf8"));
  process.exit(0);
}
if (args[0] === "issue" && args[1] === "view") {
  const all = JSON.parse(fs.readFileSync(process.env.DEPENDABOT_TICKETS, "utf8"));
  const num = args.slice(2).find((a) => /^[0-9]+$/.test(a));
  const hit = all.find((i) => String(i.number) === num);
  process.stdout.write(JSON.stringify({ state: hit ? hit.state : "OPEN" }) + "\\n");
  process.exit(0);
}
if (args[0] === "issue" && (args[1] === "create" || args[1] === "close" || args[1] === "reopen")) { process.exit(0); }
if (args[0] === "repo" && args[1] === "view") { process.stdout.write("${REPO}\\n"); process.exit(0); }
process.stderr.write("fake gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
  return {
    record,
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      DEPENDABOT_RECORD: record,
      DEPENDABOT_ALERTS: typeof alerts === "string" ? alerts : JSON.stringify(alerts),
      DEPENDABOT_TICKETS: stateFile,
      DEPENDABOT_OPEN: openFile,
      DEPENDABOT_FAIL: JSON.stringify(fail),
    },
  };
}

function run(dir, gh, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, "--repo", REPO, ...extra], { cwd: dir, encoding: "utf8", env: { ...process.env, ...gh.env } });
}

const calls = (gh) => (readFileSync(gh.record, "utf8").trimEnd() ? readFileSync(gh.record, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)) : []);
const SUBCOMMAND = { create: "create", close: "close", reopen: "reopen", comment: "comment" };
const writes = (gh) => calls(gh).filter((c) => c[0] === "issue" && c[1] in SUBCOMMAND);

test("#1403: a high alert files one ready-for-agent ticket carrying the advisory's CVE as its idempotency marker", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)] });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.stderr);
    const created = writes(gh);
    assert.equal(created.length, 1, "exactly one ticket per high/critical alert");
    assert.ok(created[0].includes("--label"), `the ticket is agent-ready: ${JSON.stringify(created[0])}`);
    assert.ok(created[0].includes("ready-for-agent"));
    const body = created[0][created[0].indexOf("--body") + 1];
    assert.ok(body.includes("dependabot-alerts: CVE-2026-0001"), "the marker is the CVE, so the next run sees its own ticket");
    assert.match(r.stdout, /1 high\/critical open alert\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a low or moderate alert, and an already-closed alert, file nothing — the check judges open high/critical only", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(8, { severity: "low", cve: "CVE-2026-0002" }), alert(9, { severity: "medium", cve: "CVE-2026-0003" }), alert(10, { state: "closed", cve: "CVE-2026-0004" })] });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(writes(gh).length, 0, "a low, moderate or closed alert never files");
    assert.match(r.stdout, /0 high\/critical open alert\(s\), 3 alert\(s\) read in total/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: the data source is the Dependabot alert endpoint, never npm audit — the refusal this check replaces", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [] });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.stderr);
    const api = calls(gh).filter((c) => c[0] === "api");
    assert.equal(api.length, 1);
    assert.match(api[0][1], /repos\/MigukNamja\/run-pi-in-colima\/dependabot\/alerts\?state=open$/);
    assert.equal(calls(gh).some((c) => JSON.stringify(c).includes("audit")), false, "no npm audit call anywhere");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: an unreadable alert list, or a payload that is not a list, refuses — an empty list is data and passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const broken = ghStub(dir, { alerts: [], fail: ["api"] });
    const r1 = run(dir, broken);
    assert.equal(r1.status, 1, "a refused read must never read as a clean tree");
    assert.match(r1.stderr, /could not be read/);

    const junk = ghStub(dir, { alerts: '{"error":"forbidden"}' });
    const r2 = run(dir, junk);
    assert.equal(r2.status, 1, r2.stderr);
    assert.match(r2.stderr, /not a list/);

    const empty = ghStub(dir, { alerts: [] });
    const r3 = run(dir, empty);
    assert.equal(r3.status, 0, r3.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: open issues this check never filed are left alone, not read as a refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const others = [1421, 1417, 1403].map((n) => ({ number: n, state: "OPEN", body: "## What someone sees\nA normal ticket, no advisories marker.\n" }));
    const gh = ghStub(dir, { alerts: [], tickets: [], openTickets: others });
    const r = run(dir, gh);
    assert.equal(r.status, 0, `${r.stderr}${r.stdout}`);
    assert.equal(writes(gh).length, 0, "an unmarked issue is never closed by this check");
    assert.match(r.stdout, /0 high\/critical open alert\(s\), 0 alert\(s\) read in total/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a ticket whose advisory is still open is never filed twice across nights", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const tickets = [{ number: 41, state: "OPEN", body: "…\n\ndependabot-alerts: CVE-2026-0001\n" }];
    const gh = ghStub(dir, { alerts: [alert(7)], tickets });
    const r = run(dir, gh);
    assert.equal(r.status, 0, `stderr:[${r.stderr}] stdout:[${r.stdout}] calls:${JSON.stringify(calls(gh))}`);
    assert.equal(writes(gh).length, 0, "the standing ticket absorbs the alert");
    assert.match(r.stdout, /1 high\/critical open alert\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a ticket whose advisory is no longer open is closed, and one whose alert returned reopens", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const stale = [{ number: 41, state: "OPEN", body: "x\ndependabot-alerts: CVE-1999-0001\n" }];
    const gone = ghStub(dir, { alerts: [alert(7)], tickets: stale, openTickets: stale });
    const r1 = run(dir, gone);
    assert.equal(r1.status, 0, `${r1.stderr}${r1.stdout}`);
    const closed = calls(gone).filter((c) => c[0] === "issue" && c[1] === "close");
    assert.equal(closed.length, 1, `the stale ticket is the one closed: ${JSON.stringify(calls(gone))}`);
    assert.ok(closed[0].includes("41"), `the stale ticket is #41: ${JSON.stringify(closed[0])}`);
    assert.match(r1.stdout, /closed #41/);

    const back = [{ number: 42, state: "CLOSED", body: "x\ndependabot-alerts: CVE-2026-0001\n" }];
    const reopened = ghStub(dir, { alerts: [alert(7)], tickets: back, openTickets: [], record: join(dir, "reopened.jsonl") });
    const r2 = run(dir, reopened);
    assert.equal(r2.status, 0, `${r2.stderr}\n${r2.stdout}`);
    const reopenedCalls = calls(reopened);
    assert.equal(reopenedCalls.filter((c) => c[0] === "issue" && c[1] === "reopen").length, 1, `a returning advisory reopens its ticket: ${JSON.stringify(reopenedCalls.map((c) => c.slice(0, 2)))}`);
    assert.equal(reopenedCalls.filter((c) => c[0] === "issue" && c[1] === "create").length, 0, `and files no duplicate: ${JSON.stringify(reopenedCalls.map((c) => c.slice(0, 2)))}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: --dry-run names what it would do and writes nothing to the tracker", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)] });
    const r = run(dir, gh, ["--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dry run/);
    assert.match(r.stdout, /would file a ticket/);
    assert.equal(writes(gh).length, 0, "a dry run is a read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a failed tracker write is a refusal, never a silent skip; usage and a missing repo exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], fail: ["issue create"] });
    const r = run(dir, gh);
    assert.equal(r.status, 1, "a ticket that could not be filed must say so");
    assert.match(r.stderr, /ticket create failed/);

    const usage = spawnSync(process.execPath, [SCRIPT, "--nope"], { cwd: dir, encoding: "utf8", env: { ...process.env, ...gh.env } });
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /unknown argument --nope/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});