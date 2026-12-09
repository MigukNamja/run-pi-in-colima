import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, ".github", "scripts", "dependabot-alerts.mjs");
const REPO = "MigukNamja/run-pi-in-colima";
const MARKER = "dependabot-alerts:";

const alert = (number, { severity = "high", cve = "CVE-2026-0001", state = "open", pkg = "minimist" } = {}) => ({
  number,
  state,
  html_url: `https://github.com/${REPO}/security/dependabot/${number}`,
  security_advisory: { severity, cve_id: cve, ghsa_id: `GHSA-${number}`, summary: `${pkg} before 1.2.6 allows command injection` },
  dependency: { package: { name: pkg }, manifest_path: "package.json" },
});

const ticket = (number, marker, state = "OPEN") => ({ number: String(number), state, body: `a ticket\n\n${MARKER} ${marker}\n` });

/**
 * A stand-in for gh that answers from fixtures written beside it. The alert
 * list and the issue search both come back in the shape `gh api --slurp`
 * really returns: one JSON array per page.
 */
function ghStub(dir, { alerts = [], tickets = [], alertsByNumber = {}, fail = [], record = join(dir, "gh-calls.jsonl") } = {}) {
  writeFileSync(join(dir, "alerts.json"), JSON.stringify(alerts));
  writeFileSync(join(dir, "tickets.json"), JSON.stringify(tickets));
  writeFileSync(join(dir, "by-number.json"), JSON.stringify(alertsByNumber));
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.DEPENDABOT_RECORD, JSON.stringify(args) + "\\n");
if (JSON.parse(process.env.DEPENDABOT_FAIL).some((f) => args.join(" ").includes(f))) {
  process.stderr.write("gh: simulated failure\\n");
  process.exit(1);
}
const url = args.find((a) => a.startsWith("repos/") || a.startsWith("search/")) ?? "";
if (args[0] === "api") {
  const byNumber = /\\/dependabot\\/alerts\\/[0-9]+$/.test(url);
  if (byNumber) {
    const hit = JSON.parse(fs.readFileSync(process.env.DEPENDABOT_BY_NUMBER, "utf8"))[url.split("/").pop()];
    if (!hit) { process.stderr.write("gh: no such alert\\n"); process.exit(1); }
    process.stdout.write(JSON.stringify(hit) + "\\n");
    process.exit(0);
  }
  if (url.startsWith("search/")) {
    const query = decodeURIComponent(url.split("q=")[1].split("&")[0]);
    const openOnly = query.includes("state:open");
    const wanted = (query.match(/"(dependabot-alerts: [^"]+)"/) || [])[1];
    const all = JSON.parse(fs.readFileSync(process.env.DEPENDABOT_TICKETS, "utf8"));
    const matched = wanted ? all.filter((i) => String(i.body ?? "").includes(wanted)) : all;
    process.stdout.write(JSON.stringify([(openOnly ? matched.filter((i) => i.state === "OPEN") : matched).map((i) => ({ ...i, state: i.state.toLowerCase() }))]) + "\\n");
    process.exit(0);
  }
  if (url.includes("dependabot/alerts")) {
    const payload = JSON.parse(fs.readFileSync(process.env.DEPENDABOT_ALERTS, "utf8"));
    process.stdout.write(JSON.stringify([payload]) + "\\n");
    process.exit(0);
  }
}
if (args[0] === "issue" && args[1] === "view") {
  const all = JSON.parse(fs.readFileSync(process.env.DEPENDABOT_TICKETS, "utf8"));
  const num = args.slice(2).find((a) => /^[0-9]+$/.test(a));
  const hit = all.find((i) => String(i.number) === num);
  process.stdout.write(JSON.stringify({ state: hit ? hit.state : "OPEN" }) + "\\n");
  process.exit(0);
}
if (args[0] === "issue" && ["create", "close", "reopen"].includes(args[1])) process.exit(0);
if (args[0] === "repo" && args[1] === "view") { process.stdout.write("${REPO}\\n"); process.exit(0); }
process.stderr.write("fake gh: unexpected call " + JSON.stringify(args) + "\\n");
process.exit(2);
`, { mode: 0o755 });
  return { record, env: { PATH: `${dir}:${process.env.PATH}`, DEPENDABOT_RECORD: record, DEPENDABOT_ALERTS: "alerts.json", DEPENDABOT_TICKETS: "tickets.json", DEPENDABOT_BY_NUMBER: "by-number.json", DEPENDABOT_FAIL: JSON.stringify(fail) } };
}

function run(dir, gh, extra = []) {
  const r = spawnSync(process.execPath, [SCRIPT, "--repo", REPO, ...extra], { cwd: dir, encoding: "utf8", env: { ...process.env, ...gh.env, GH_CONFIG_DIR: "", HOME: dir } });
  return { ...r, verdict: `status=${r.status}\n${r.stderr}${r.stdout}` };
}

const calls = (gh) => readFileSync(gh.record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const acts = (gh, sub) => calls(gh).filter((c) => c[0] === "issue" && c[1] === sub);

test("#1403: a high alert files one ready-for-agent ticket keyed on the alert and its advisory id", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    const created = acts(gh, "create");
    assert.equal(created.length, 1, "exactly one ticket per high/critical alert");
    assert.ok(created[0].includes("ready-for-agent"), "the ticket is agent-ready");
    assert.ok(created[0].at(-1).includes(`${MARKER} 7:CVE-2026-0001`), "the marker names the alert and its CVE, so the next run sees its own ticket");
    assert.match(r.stdout, /1 high\/critical open alert\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a GHSA-only advisory files under its GHSA id, since it has no CVE", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const noCve = { ...alert(11), security_advisory: { severity: "high", cve_id: null, ghsa_id: "GHSA-2026-9", summary: "x" } };
    const gh = ghStub(dir, { alerts: [noCve], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.ok(acts(gh, "create")[0].at(-1).includes(`${MARKER} 11:GHSA-2026-9`), "the marker falls back to the GHSA id");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a low or moderate alert, and an already-closed alert, file nothing — the check judges open high/critical only", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(8, { severity: "low", cve: "CVE-2026-0002" }), alert(9, { severity: "medium", cve: "CVE-2026-0003" }), alert(10, { state: "closed", cve: "CVE-2026-0004" })], record: join(dir, "gh.jsonl") });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(acts(gh, "create").length, 0, "a low, moderate or closed alert never files");
    assert.match(r.stdout, /0 high\/critical open alert\(s\), 3 alert\(s\) read in total/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: the data source is the Dependabot alert endpoint, never npm audit — the refusal this check replaces", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    const read = calls(gh).find((c) => c[0] === "api" && c[1].includes("/dependabot/alerts?"));
    assert.ok(read, `the alert endpoint is read: ${JSON.stringify(calls(gh).map((c) => c[1]))}`);
    assert.ok(read.includes("--slurp"), `a multi-page payload stays one array: ${JSON.stringify(read)}`);
    assert.equal(calls(gh).some((c) => JSON.stringify(c).includes("audit")), false, "no npm audit call anywhere");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: an unreadable alert list, or a payload that is not a list, refuses — an empty list is data and passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const broken = ghStub(dir, { alerts: [], fail: ["dependabot/alerts?"], record: join(dir, "broken.jsonl") })
    const r1 = run(dir, broken);
    assert.equal(r1.status, 1, "a refused read must never read as a clean tree");
    assert.match(r1.stderr, /could not be read/);

    const junk = ghStub(dir, { alerts: [], record: join(dir, "junk.jsonl") })
    writeFileSync(join(dir, "alerts.json"), JSON.stringify({ message: "Not Found" }));
    const r2 = run(dir, junk);
    assert.equal(r2.status, 1, r2.verdict);
    assert.match(r2.stderr, /not a list/);

    const empty = ghStub(dir, { alerts: [], record: join(dir, "empty.jsonl") })
    assert.equal(run(dir, empty).status, 0, "an empty alert list is data, not a refusal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: the marker search paginates whole, so a ticket past the first page is never filed twice", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], tickets: [ticket(41, "7:CVE-2026-0001")], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(acts(gh, "create").length, 0, "the standing ticket absorbs the alert");
    const searches = calls(gh).filter((c) => c[0] === "api" && c[1].startsWith("search/"));
    assert.ok(searches.length >= 1, "the standing ticket is found by search, not by a capped issue list");
    assert.ok(searches[0].includes("--slurp"), "the marker search paginates whole: " + JSON.stringify(searches[0]));
    assert.equal(searches[0].some((a) => a.startsWith("--limit")), false, "no row cap can hide a ticket past the first page");
    assert.match(r.stdout, /1 high\/critical open alert\(s\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: open issues this check never filed are left alone, not read as a refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const others = [1421, 1417, 1403].map((n) => ({ number: String(n), state: "OPEN", body: "## What someone sees\nA normal ticket, no advisories marker.\n" }));
    const gh = ghStub(dir, { alerts: [], tickets: others, record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(acts(gh, "close").length, 0, "an unmarked issue is never closed by this check");
    assert.match(r.stdout, /0 high\/critical open alert\(s\), 0 alert\(s\) read in total/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a ticket closes only on an alert that positively reads settled — absence from the list is not enough", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const settled = ghStub(dir, { alerts: [], tickets: [ticket(41, "1999:CVE-1999-0001")], alertsByNumber: { 1999: { state: "fixed" } }, record: join(dir, "settled.jsonl") });
    const r1 = run(dir, settled);
    assert.equal(r1.status, 0, r1.verdict);
    assert.equal(acts(settled, "close").length, 1, `the settled advisory's ticket is the one closed: ${JSON.stringify(calls(settled).map((c) => c.slice(0, 2)))}`);
    assert.match(r1.stdout, /closed #41/);
    assert.equal(calls(settled).some((c) => c[0] === "api" && c[1].endsWith("/dependabot/alerts/1999")), true, "the close is decided by reading that alert, not by its absence");

    const autoDismissed = ghStub(dir, { alerts: [], tickets: [ticket(43, "2000:GHSA-2000")], alertsByNumber: { 2000: { state: "auto_dismissed" } }, record: join(dir, "auto.jsonl") });
    const rAuto = run(dir, autoDismissed);
    assert.equal(rAuto.status, 0, rAuto.verdict);
    assert.equal(acts(autoDismissed, "close").length, 1, `an auto-dismissed alert is settled too, not a ticket left open forever: ${JSON.stringify(acts(autoDismissed).map((c) => c[1]))}`);

    const gone = ghStub(dir, { alerts: [], tickets: [ticket(45, "9999:GHSA-9999")], alertsByNumber: {}, record: join(dir, "gone.jsonl"), fail: ["/dependabot/alerts/9999"] });
    const rGone = run(dir, gone);
    assert.equal(rGone.status, 0, rGone.verdict);
    assert.equal(acts(gone, "close").length, 0, "an alert read that 404s — gone, or not visible — is unknown, never settled");

    const stillOpen = ghStub(dir, { alerts: [], tickets: [ticket(44, "2001:GHSA-2001")], alertsByNumber: { 2001: { state: "open" } }, record: join(dir, "open.jsonl") });
    const rOpen = run(dir, stillOpen);
    assert.equal(acts(stillOpen, "close").length, 0, "an alert still reading open is never closed");

    const blind = ghStub(dir, { alerts: [], tickets: [ticket(41, "1999:CVE-1999-0001")], alertsByNumber: {}, record: join(dir, "blind.jsonl") });
    const r2 = run(dir, blind);
    assert.equal(r2.status, 0, r2.verdict);
    assert.equal(acts(blind, "close").length, 0, "an alert this read cannot settle leaves its ticket open");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a ticket whose alert returned reopens instead of filing a duplicate", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], tickets: [ticket(42, "7:CVE-2026-0001", "CLOSED")], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(acts(gh, "reopen").length, 1, "a returning advisory reopens its ticket");
    assert.equal(acts(gh, "create").length, 0, "and files no duplicate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a closed ticket whose alert returned is reopened, never filed a second time", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], tickets: [ticket(42, "7:CVE-2026-0001", "CLOSED")], record: join(dir, "closed.jsonl") });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.deepEqual(acts(gh, "reopen").map((c) => c.at(-1)), ["42"], "the closed ticket comes back");
    assert.equal(acts(gh, "create").length, 0, "and no second ticket is filed for the same alert");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1693: an open standing ticket is preferred over a closed one carrying the same marker", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], tickets: [ticket(40, "7:CVE-2026-0001", "OPEN"), ticket(42, "7:CVE-2026-0001", "CLOSED")], record: join(dir, "both.jsonl") });
    const r = run(dir, gh);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(acts(gh, "reopen").length, 0, "the open ticket is the live one, nothing is reopened");
    assert.equal(acts(gh, "create").length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: --dry-run names what it would do and writes nothing to the tracker", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], record: join(dir, "gh.jsonl") })
    const r = run(dir, gh, ["--dry-run"]);
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /dry run/);
    assert.match(r.stdout, /would file a ticket/);
    assert.equal(acts(gh, "create").length + acts(gh, "close").length + acts(gh, "reopen").length, 0, "a dry run is a read");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1403: a failed tracker write is a refusal, never a silent skip; usage exits 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "dependabot-"));
  try {
    const gh = ghStub(dir, { alerts: [alert(7)], fail: ["issue create"], record: join(dir, "gh.jsonl") })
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