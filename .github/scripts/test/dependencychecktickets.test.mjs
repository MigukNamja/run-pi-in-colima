import { test } from "node:test";
import assert from "node:assert/strict";

import { labelFor } from "../dependency-tickets.mjs";
import { baseWorld, calls, cleanUp, release, run, dependencySandbox, ticket, writes, MARKER } from "./dependencycheckharness.mjs";

const SURFACE = { paths: [{ path: "vito/cezar/lib/tools.list" }, { path: "package-lock.json" }], manifests: [{ path: "package.json" }] };

const staleFd = () => { const w = baseWorld(); w.reads["repos/sharkdp/fd/releases/latest"] = release("v10.5.2"); return w; };

test("#1787: the label follows the dependency surface, so a pin a human-only path holds is never filed agent-ready", () => {
  assert.equal(labelFor({ name: "zanity", pinPath: "vito/cezar/lib/tools.list" }, SURFACE), "ready-for-human", "the tools.list pin is a declared path");
  assert.equal(labelFor({ name: "@colifyit/typebox", pinPath: "package-lock.json" }, SURFACE), "ready-for-human", "the lockfile pin is a declared path");
  assert.equal(labelFor({ name: "typebox", pinPath: "package.json" }, SURFACE), "ready-for-human", "a declared manifest holds its own pins");
  assert.equal(labelFor({ name: "some-tool", pinPath: "docs/agents/host-profile.md" }, SURFACE), "ready-for-agent", "agent-ready only once the pin is proved off the surface");
  assert.equal(labelFor({ name: "no-pin-path" }, SURFACE), "ready-for-human", "a row whose pin file is unknown is not filed agent-ready — an unclassifiable ticket costs a night");
  assert.equal(labelFor({ name: "zanity", pinPath: "vito/cezar/lib/tools.list" }, {}), "ready-for-human", "a surface that declares nothing is not a licence to file agent-ready");
  assert.equal(labelFor({ name: "zanity", pinPath: "vito/cezar/lib/tools.list" }, { paths: ["vito/cezar/lib/tools.list"] }), "ready-for-human", "a surface whose entries are not the declared shape reads as declaring nothing");
});

test("#1445: one ticket per dependency keyed on its name, so ten releases in a day stay one ticket", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.reads["repos/benomahony/zanity/releases/latest"] = release("v0.7.20");
    const filed = run(dir, world);
    assert.equal(filed.status, 0, filed.verdict);
    const created = writes(dir, "create");
    assert.equal(created.length, 1, `exactly one ticket, for the one stale dependency: ${JSON.stringify(created)}`);
    assert.ok(created[0].includes("ready-for-human"), "the ticket is filed for a human: its pin is on the dependency surface and an agent commit there is refused");
    assert.equal(created[0].includes("ready-for-agent"), false, `no ready-for-agent ticket: ${JSON.stringify(created)}`);
    assert.ok(created[0].at(-1).includes(`${MARKER} zanity`), "the marker names the dependency and not the version");
    assert.equal(created[0].some((a) => typeof a === "string" && a.startsWith("--title") && a.includes("0.7")), false, "the title carries no version");

    const again = baseWorld();
    again.reads["repos/benomahony/zanity/releases/latest"] = release("v0.7.21");
    again.tickets = [ticket(41, "zanity", { version: "0.7.20" })];
    const updated = run(dir, again);
    assert.equal(updated.status, 0, updated.verdict);
    assert.equal(writes(dir, "create").length, 1, "the newer release updates the standing ticket, it does not open a second");
    assert.equal(writes(dir, "edit").length, 1, `the body is rewritten to the new version: ${JSON.stringify(writes(dir, "edit"))}`);
  } finally {
    cleanUp(dir);
  }
});

test("#1445: a ticket closes only on a positive read that the pin is current — a failed read closes nothing", () => {
  const dir = dependencySandbox();
  try {
    const current = baseWorld();
    current.tickets = [ticket(41, "zanity", { version: "0.7.18" })];
    const r = run(dir, current);
    assert.equal(r.status, 0, r.verdict);
    assert.equal(writes(dir, "close").length, 1, "the pin reads current, so the standing ticket closes");
    assert.ok(writes(dir, "close")[0].includes("41"));

    const blind = baseWorld();
    blind.tickets = [ticket(42, "zanity", { version: "0.7.18" })];
    blind.reads["repos/benomahony/zanity/releases/latest"] = { status: 1, stderr: "gh: Forbidden (HTTP 403)\n" };
    assert.equal(run(dir, blind).status, 1, "the unreadable row exits 1");
    assert.equal(writes(dir, "close").length, 1, "the unreadable row's ticket is left open — absence is not evidence");

    const untouched = baseWorld();
    untouched.tickets = [ticket(43, "somebody-elses-ticket")];
    assert.equal(run(dir, untouched).status, 0, "a ticket this check never filed is never touched");
    assert.equal(writes(dir, "close").length + writes(dir, "edit").length, 1, "one close, and nothing else");

    const reopened = baseWorld();
    reopened.tickets = [ticket(44, "zanity", { state: "CLOSED", version: "0.7.19" })];
    reopened.reads["repos/benomahony/zanity/releases/latest"] = release("v0.7.20");
    assert.equal(run(dir, reopened).status, 0, "a closed ticket whose dependency fell behind again reopens");
    assert.equal(writes(dir, "reopen").length, 1, `the reopen is the whole write: ${JSON.stringify(writes(dir, "reopen"))}`);
    assert.equal(writes(dir, "create").length, 0, "a reopen never becomes a second ticket");
  } finally {
    cleanUp(dir);
  }
});

test("#1445: the search API answers state in lower case, and a ticket is judged on that answer", () => {
  const dir = dependencySandbox();
  try {
    const closed = baseWorld();
    closed.tickets = [ticket(41, "zanity", { state: "CLOSED", version: "0.7.18" })];
    assert.equal(closed.tickets[0].state, "closed", "the fixture speaks what the search API speaks");
    closed.reads["repos/benomahony/zanity/releases/latest"] = release("v0.7.20");
    assert.equal(run(dir, closed).status, 0, "a lower-case closed ticket whose dependency fell behind reopens");
    assert.equal(writes(dir, "reopen").length, 1, `the reopen happens: ${JSON.stringify(writes(dir, "reopen"))}`);
    assert.equal(writes(dir, "create").length, 0, "and it is a reopen, never a second ticket");

    const open = baseWorld();
    open.tickets = [ticket(42, "zanity", { state: "OPEN", version: "0.7.18" })];
    assert.equal(open.tickets[0].state, "open", "the fixture speaks what the search API speaks");
    assert.equal(run(dir, open).status, 0, "a lower-case open ticket whose pin reads current closes");
    assert.equal(writes(dir, "close").length, 1, `the close happens: ${JSON.stringify(writes(dir, "close"))}`);
  } finally {
    cleanUp(dir);
  }
});

test("#1445: a tracker outage files nothing and exits 1 — a run that cannot read the standing tickets cannot know what is new", () => {
  const dir = dependencySandbox();
  try {
    const world = staleFd();
    world.searchOk = false;
    const r = run(dir, world);
    assert.equal(r.status, 1, r.verdict);
    assert.match(r.stderr, /the standing tickets could not be read — no write at all this run/);
    assert.match(r.stdout, /stale fd/, "the finding is still reported, it is only not filed");
    assert.equal(calls(dir).filter((c) => c[0] === "issue").length, 0, "no create, no edit, no close while the search is blind — a duplicate per run is the failure this prevents");

    const refused = staleFd();
    refused.writesOk = false;
    const r2 = run(dir, refused);
    assert.equal(r2.status, 1, "a refused write exits 1, it is never a quiet pass");
    assert.match(r2.stderr, /the tracker write failed/);

    const dry = staleFd();
    const r3 = run(dir, dry, ["--dry-run"]);
    assert.equal(r3.status, 0, r3.verdict);
    assert.match(r3.stdout, /stale fd/, "a dry run still reports what it would file");
  } finally {
    cleanUp(dir);
  }
});

test("#1788: a CLOSED standing ticket is reopened and its body rewritten by the read that reopened it", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.npm["pkg-exact"] = { body: "1.2.0\n" };
    world.tickets = [ticket(51, "pkg-exact", { state: "CLOSED", version: "1.0.0" })];
    const r = run(dir, world);
    assert.equal(r.status, 0, r.verdict);
    assert.deepEqual(writes(dir, "reopen").map((c) => c[4]), ["51"], "the closed ticket reopens on the stale read");
    const edits = writes(dir, "edit");
    assert.equal(edits.length, 1, "and the reopen does not leave the body of the run that closed it behind");
    const body = edits[0][edits[0].indexOf("--body") + 1];
    assert.match(body, /- latest: `1\.2\.0`/, "the body names the latest this read saw, not the one that closed it");
    assert.match(body, /- pinned: `1\.0\.0`/, "and the pin the lock carries");

    const fresh = baseWorld();
    fresh.npm["pkg-exact"] = { body: "1.2.0\n" };
    fresh.tickets = [ticket(51, "pkg-exact", { state: "CLOSED", version: "1.2.0" })];
    assert.equal(run(dir, fresh).status, 0);
    assert.equal(writes(dir, "reopen").length, 2, "the second run reopens too — its state is read from the search, not carried over");
    assert.equal(writes(dir, "edit").length, 1, "a body that already names the read is never rewritten a second time");
  } finally {
    cleanUp(dir);
  }
});

test("#1788: a refused reopen writes no body at all", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.npm["pkg-exact"] = { body: "1.2.0\n" };
    world.tickets = [ticket(51, "pkg-exact", { state: "CLOSED", version: "1.0.0" })];
    const refused = run(dir, { ...world, refuse: ["reopen"] });
    assert.equal(refused.status, 1, refused.verdict);
    assert.match(refused.stderr, /the tracker write failed/, "a reopen the tracker refused is a refusal even when the edit would have gone through");
    assert.equal(writes(dir, "edit").length, 0, "a ticket the tracker would not reopen gets no body edit either");
  } finally {
    cleanUp(dir);
  }
});

test("#1788: a dry run over a CLOSED ticket announces the reopen and the body it would carry", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.npm["pkg-exact"] = { body: "1.2.0\n" };
    world.tickets = [ticket(51, "pkg-exact", { state: "CLOSED", version: "1.0.0" })];
    const dry = run(dir, world, ["--dry-run"]);
    assert.equal(dry.status, 0, dry.verdict);
    assert.match(dry.stdout, /would reopen the pkg-exact ticket/);
    assert.match(dry.stdout, /would update the pkg-exact ticket to 1\.2\.0/);
    assert.equal(calls(dir).filter((c) => c[0] === "issue").length, 0, "a dry run is a read");
  } finally {
    cleanUp(dir);
  }
});

test("#1445: --dry-run prints what it would file and writes nothing to the tracker", () => {
  const dir = dependencySandbox();
  try {
    const world = baseWorld();
    world.reads["repos/sharkdp/fd/releases/latest"] = { body: { tag_name: "v10.5.2", published_at: "2020-01-01T00:00:00Z" } };
    const r = run(dir, world, ["--dry-run"]);
    assert.equal(r.status, 0, r.verdict);
    assert.match(r.stdout, /dry run, no tracker writes/);
    assert.match(r.stdout, /would file a ready-for-human ticket for fd/, "the dry run names the class it would file");
    assert.equal(calls(dir).filter((c) => c[0] === "issue").length, 0, "a dry run is a read");
  } finally {
    cleanUp(dir);
  }
});
