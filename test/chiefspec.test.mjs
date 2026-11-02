import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const SPEC = resolve(import.meta.dirname, "..", "docs", "specs", "chief-bridge.md");

const spec = () => readFileSync(SPEC, "utf8");

test("spec exists with a status header and the v1 scope sentence at the top", () => {
  assert.ok(existsSync(SPEC), "docs/specs/chief-bridge.md must exist");
  const md = spec();
  assert.match(md, /specs\/chief-bridge\.md/, "self-referencing file name");
  assert.match(md, /\*\*Status:\*\*/, "status line near the top");
  assert.match(
    md,
    /commands its own crew \(agents it spawned\) and observes every other pi agent[\s\S]{0,80}never relays commands to agents it did not spawn/,
    "the owner-confirmed v1 scope sentence, verbatim shape, at the top",
  );
});

test("container-side arm: pinned firstmate ref, baked herdr CLI, chief-home volume, single instance", () => {
  const md = spec();
  assert.match(md, /container-side/, "the owner-decided deployment arm");
  assert.match(md, /Dockerfile\.chief/, "the pinned-ref image artifact (D2 noun)");
  assert.match(md, /firstmate ref[\s\S]{0,60}pinned[\s\S]{0,200}no pull at start/, "ref pinned in the image, never pulled at start");
  assert.match(md, /herdr CLI/, "the P0 gap: herdr CLI baked into the image (absent in containers at gate time)");
  assert.match(md, /chief-home/, "FM_HOME as the named volume");
  assert.match(md, /--name[\s\S]{0,40}chief|fixed .--name./, "single instance via docker fixed name (no lock file)");
});

test("step-0 verification: installed herdr report-credential support, Appendix-A-shaped fallback, ratification gate", () => {
  const md = spec();
  assert.match(md, /herdr --version/, "the verification names the installed-version check");
  assert.match(md, /0\.9\.5/, "the recorded upstream fact (unshipped through 0.9.5)");
  assert.match(md, /pane\.report_agent/, "Appendix A ask-2 report methods named");
  assert.match(md, /synthesiz[\s\S]{0,200}Appendix-A-shaped report-only tokens/, "Plan B: proxy synthesizes the credential shape");
  assert.match(md, /is ratified[\s\S]{0,80}before the implementation/, "the synthesis variant is ratified before implementation");
  assert.match(md, /raw `?herdr\.sock/, "the §5 posture bar restated");
  assert.match(md, /127\.0\.0\.1/, "host-local proxy bind");
  assert.match(md, /report-class/, "the proxy forwards report-class calls only");
});

test("D1 lifecycle: manual start, chief verbs, truthful end-to-end status heartbeat", () => {
  const md = spec();
  assert.match(md, /chief\.sh start/, "manual start is the only way the Chief appears");
  assert.match(md, /stays down until started/, "crash or reboot keeps it down (upgrade rungs deferred)");
  assert.match(md, /start\|stop\|status\|restart\|logs/, "the D2 verb set");
  assert.match(md, /process-alive ≠ channel-alive/, "container-up must not read as Chief-working");
  assert.match(md, /heartbeat/, "status probes end to end");
});

test("D3 approvals: static allowlist inside, boundary classes structurally unavailable, audit log precondition", () => {
  const md = spec();
  assert.match(md, /static allowlist/, "in-repo, reviewed, diffable allowlist");
  assert.match(md, /structurally unavailable|structurally out of reach/, "push/host-mount-write classes cannot be reached, not prompted");
  assert.match(md, /the log is the only evidence/, "audit-log precondition, the D3 rationale verbatim");
  assert.match(md, /chief-audit\.log/, "the audit log has a location");
  assert.match(md, /ALLOW[\s\S]{0,40}DENY|DENY[\s\S]{0,40}ALLOW/, "decisions recorded, denials included");
});

test("universe feed: pull-based, herdr census + pi-session tails, read scope stated as nothing-more", () => {
  const md = spec();
  assert.match(md, /herdr pane census/, "surface 1");
  assert.match(md, /transcript tails/, "surface 2");
  assert.match(md, /pull/, "firstmate pulls; the repo never pushes");
  assert.match(md, /what the feed may read and nothing more/, "the read-scope statement, owner wording");
  assert.match(md, /read-only/, "the mount and the proxy path are read-only");
});

test("timeboxed go/no-go: a number, the owner kill criterion, and the GO/NO-GO consequences", () => {
  const md = spec();
  assert.match(md, /[Tt]imebox:?\s*\**\s*\d/, "a concrete timebox number");
  assert.match(md, /herdr census plus ≥1 recent pi-session tail into firstmate's context within the timebox, kill it/, "kill criterion, owner wording");
  assert.match(md, /manual chase-down/, "the fallback on kill");
  assert.match(md, /GO[\s\S]{0,200}implementation|implementation child/, "GO births the implementation ticket");
});

test("acceptance criteria reprise the gate probes: isolation, visibility, liveness, hygiene, security, audit", () => {
  const md = spec();
  assert.match(md, /dispatch isolation/i, "own-crew commands only");
  assert.match(md, /fleet visibility/i, "census incl. ≥1 external agent");
  assert.match(md, /kill\/restart reconciliation/, "docker-lifecycle liveness");
  assert.match(md, /host-tree hygiene|host main tree/, "zero host-tree writes");
  assert.match(md, /`git status --porcelain`/, "the checkout stays clean, checked mechanically");
});

test("integration rule 2 and out-of-scope boundaries stand in the spec", () => {
  const md = spec();
  assert.match(md, /\/afk\/` and `\/quiet/, "firstmate's afk surface named");
  assert.match(md, /never replaces it|never replaces the AFK/, "the Chief is additive");
  assert.match(md, /#251/, "v2 adoption research stays out of v1");
});

test("A1.7 interim slice: the payload-swap divergences are recorded and the voided smoke one-liner is annotated (#294)", () => {
  const md = spec();
  assert.match(md, /A1\.7 Interim slice/, "the interim slice has a named home in the contract");
  assert.match(md, /`docker run -d -i` \(no `-t`\)/, "the interim run flags recorded — a reviewer cannot 'correct' them back to the pty shape");
  assert.match(md, /fd-guard `exec 3<&0` stays/, "the hold mechanism recorded");
  assert.match(md, /TERM → bounded wait \(≤5s\) → SIGKILL/, "the interim teardown recorded — the EOF shutdown belongs to the driver");
  assert.match(md, /rotation pinned \(`max-size=10m`, `max-file=3`\)/, "the interim event sink + rotation recorded");
  assert.match(md, /docker attach --sig-proxy=false/, "the interim drive channel recorded");
  assert.match(md, /no in-band exit in the no-tty shape/, "the attach exit story is source-grounded: the escape proxy is tty-only, Ctrl-C is caught by the client");
  assert.match(md, /disconnect, not a stdin EOF/, "a killed client is safe — StdinOnce=false keeps stdin open across attach sessions");
  assert.match(md, /Ctrl-D is forbidden/, "in-band stdin EOF is pi's A1.0 orderly shutdown — never type Ctrl-D in the attach");
  assert.match(md, /second firstmate session/, "the A1.5 annotation names the post-swap lock fact");
  assert.match(md, /zero assistant entries/, "the A1.5 annotation names the EOF-abort evidence");
  assert.match(md, /where it \*\*passed\*\*/, "the A1.5 annotation records the gate outcome");
  assert.match(md, /the crew probe passed through this channel/, "the A1.7 executed line records the pass evidence and clears the driver build");
});

test("A1.8 driver slice: the §A1.2–A1.4 end-state is implemented and the §A1.7 interim is retired (#294)", () => {
  const md = spec();
  assert.match(md, /A1\.8 Driver slice/, "the driver slice has a named home in the contract");
  assert.match(md, /bin\/lib\/chief-rpc-driver\.mjs/, "the driver source is named at its repo path");
  assert.match(md, /transparent JSONL multiplexer, not pi's `RpcClient`/, "the ADR-0019 deviation is stated where a reviewer would look for the RpcClient build");
  assert.match(md, /ADR-0019/, "the decision record is linked");
  assert.match(md, /drops `-i`/, "the run-flag divergence from A1.7 is named — the driver owns pi's stdio");
  assert.match(md, /fd-guard `exec 3<&0` is gone/, "the interim hold mechanism's retirement is recorded");
  assert.match(md, /cancelled immediately/, "the zero-clients dialog posture is recorded (the #294-ratified reading)");
  assert.match(md, /CHIEF_DIALOG_SLA_MS/, "the SLA env is named");
  assert.match(md, /First matching response wins/, "the dialog race rule is recorded");
  assert.match(md, /bin\/chief\.sh rpc/, "the raw-pipe client verb is recorded");
  assert.match(md, /bin\/chief\.sh prompt/, "the one-shot prompt verb is recorded");
  assert.match(md, /CHIEF_RPC_DRIVER_SHA256/, "the build cache-busting sha256 pin is recorded");
  assert.match(md, /test\/chiefdriver\.test\.mjs/, "the offline driver suite is named");
});
