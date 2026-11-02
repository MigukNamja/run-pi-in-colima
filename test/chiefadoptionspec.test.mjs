import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const SPEC = resolve(import.meta.dirname, "..", "docs", "specs", "chief-adoption.md");

const spec = () => readFileSync(SPEC, "utf8");

test("spec exists with a status header and the amended scope sentence at the top", () => {
  assert.ok(existsSync(SPEC), "docs/specs/chief-adoption.md must exist");
  const md = spec();
  assert.match(md, /specs\/chief-adoption\.md/, "self-referencing file name");
  assert.match(md, /\*\*Status:\*\*/, "status line near the top");
  assert.match(md, /never \*\*without a recorded, human-approved adoption\*\*/, "the v2 one-directional amendment, verbatim");
  assert.match(md, /Observation rights are untouched/, "observation is unchanged — only command authority moves");
});

test("mandate shape: deep identity, append-only store, scoped nonce, grant block binds dialog ids", () => {
  const md = spec();
  assert.match(md, /mandates\/<mandate_id>\.json/, "the chief-home store path");
  assert.match(md, /append-only[\s\S]{0,120}status flips, never deletes/, "records flip, never delete");
  assert.match(md, /agent_session_path[\s\S]{0,200}deep identity — the load-bearing leg/, "pane ids are reusable; the session path is identity");
  assert.match(md, /pid[\s\S]{0,40}process-start discriminator/, "the liveness anchor is pid + start discriminator, never pid alone");
  assert.match(md, /digest over bytes `\[0, offset\)`/, "prefix-based digest semantics");
  assert.match(md, /len ≥ offset/, "a match is prefix-at-offset, not exact-length equality");
  assert.match(md, /per-mandate nonce/, "scoped, not global");
  assert.match(md, /grant\{at, client, dialog_id, audit_seq\}/, "the grant block shape");
  assert.match(md, /dialog request\/response ids are \*\*bound into the mandate\*\*/, "dialog ids bind into the grant");
});

test("path canonicalization: attacker-influenced input, escape-only rejection, symlinked homes keep working", () => {
  const md = spec();
  assert.match(md, /attacker-influenced input/, "the threat model stated where the field is defined");
  assert.match(md, /resolve the allowlisted roots first \(realpath\), then canonicalize the candidate and reject only escapes/, "the resolution order, verbatim");
  assert.match(md, /Blanket symlink rejection is forbidden/, "legitimate symlinked ~/.pi layouts must keep working");
  assert.match(md, /`<repo>\/\.sandcastle\/pi-sessions\/`[\s\S]{0,120}`~\/\.pi\/agent\/sessions\/`/, "both allowlisted roots named host-side");
  assert.match(md, /never a host-home mount/, "no ~/.pi mount into the container — the proxy reads host-side");
});

test("reconcile-on-start: strictly conjunctive, no OR-fallback, stale never silent re-bind, checks split by site", () => {
  const md = spec();
  assert.match(md, /strictly conjunctive/, "the match rule");
  assert.match(md, /\*\*No OR-fallback\*\*/, "a failed check never resolves via the remaining fields");
  assert.match(md, /Mismatches go `stale`, never silently re-bind/, "the anti-case");
  assert.match(md, /The digest is not a per-command check/, "digest-per-command would invalidate a mandate mid-task");
  assert.match(md, /digest at adoption \/ reconcile \/ periodic re-attest/, "digest site");
  assert.match(md, /pane \+ liveness \+ canonical path at every command/, "per-command site");
  assert.match(md, /deliberate false negative/, "the transcript-advancement demotion is stated as such");
  assert.match(md, /human resumes an adopted session path in a new pane → no auto-adopt/, "the mandated anti-case");
  assert.match(md, /herdr restart restores the original pane[\s\S]{0,80}re-adopt succeeds without a dialog/, "the mandated happy case");
});

test("authority-transition gate: two classes, fail-closed dialog policy, adoption SLA rules", () => {
  const md = spec();
  assert.match(md, /\(a\) reconciliation[\s\S]{0,400}no fresh approval/, "class-a resumes without a dialog");
  assert.match(md, /human approval at the moment of transfer/, "class-b requires the human in the loop");
  assert.match(md, /zero clients attached → immediate cancel/, "the driver's fail-closed posture, verbatim");
  assert.match(md, /unanswered with clients → cancel at the SLA/, "SLA cancellation");
  assert.match(md, /a cancelled dialog is a logged event/, "cancellations are real events");
  assert.match(md, /CHIEF_ADOPTION_SLA_MS/, "the dedicated adoption SLA env");
  assert.match(md, /lengthens \*\*only the dialog wait while clients are attached\*\*/, "the SLA never relaxes the zero-clients cancel");
  assert.match(md, /resolves to \*\*deny, not adopt\*\*/, "timeout with a human attached denies");
  assert.match(md, /verified facts, not claims/, "the dialog presents verified facts");
  assert.match(md, /refuse to offer — never offer a guess/, "unverifiable identity never offers");
  assert.match(md, /eligibility hint only, never the approval root/, "approval files are hints, never roots");
  assert.match(md, /Over-enumerated panes[\s\S]{0,120}class-b, never class-a/, "over-enumeration defaults to class-b");
  assert.match(md, /proxy-proposed → driver-rendered/, "the ratified primary gate shape");
  assert.match(md, /driver token/, "the separate per-start driver secret");
  assert.match(md, /adoption marker/, "the extension_ui convergence path is named");
  assert.match(md, /same pending record — first resolution wins/, "no double-adoption race between the two shapes");
});

test("never-list and revocation hold under any mandate", () => {
  const md = spec();
  assert.match(md, /`pane\.release_agent`[\s\S]{0,120}`pane\.close` on a foreign pane/, "the foreign-pane never-list");
  assert.match(md, /`agent\.start` \*\*rejected\*\* \(ADR-0002/, "agent.start is recorded as deliberately unused");
  assert.match(md, /Revocation is dead at the proxy immediately/, "the proxy's record is the authority");
  assert.match(md, /`bin\/chief\.sh mandate revoke <id>`/, "the human revocation verb");
  assert.match(md, /stall-timeout auto-revoke/, "unreachable mandates resolve inert");
  assert.match(md, /manual escape hatch/, "the human's direct-herdr escape is documented");
});

test("command channel: split custody, refuse-not-queue, proxy-enforced read-back", () => {
  const md = spec();
  assert.match(md, /The container never gains raw `herdr\.sock` access/, "the v1 invariant restated");
  assert.match(md, /No proxy resume-argvs on foreign panes/, "G3 avoidance");
  assert.match(md, /The Chief \*\*proposes\*\*[\s\S]{0,200}proxy \*\*verifies\*\*[\s\S]{0,200}attests its own\*\*[\s\S]{0,80}append-only, fsynced, \*\*checksum-chained\*\* grant ledger that the Chief cannot forge/, "split custody, verbatim shape");
  assert.match(md, /no command path bypasses the proxy's own attested record, and no single confused writer — Chief or proxy — can mint authority alone/, "the security property, verbatim");
  assert.match(md, /Chief-side state alone is not a gate/, "the one-layer flaw is named");
  assert.match(md, /truncated ledger tail fail closed — never "repaired" into validity/, "truncation fails closed");
  assert.match(md, /nonce ordering is per-mandate monotonic/, "replay kill");
  assert.match(md, /clock skew beyond a bounded window is a refusal/, "skew bound");
  assert.match(md, /`agent\.prompt`/, "the primary verb");
  assert.match(md, /\*\*Busy = refuse with a bounded-backoff retryable error — never queue\.\*\*/, "busy policy, verbatim");
  assert.match(md, /Busy is \*\*observed, not assumed\*\*/, "the busy observation is specified");
  assert.match(md, /read-back is the mandatory confirmation half before re-prompt/, "read-back mandatory");
  assert.match(md, /refused `readback_required`/, "the proxy enforces read-back mechanically");
  assert.match(md, /`delivered` \/ `confirmed` \/ `unknown` honestly/, "disposition honesty");
  assert.match(md, /composer proofs/, "the raw fallback stays behind firstmate-grade proofs");
});

test("census: registrations lie, asymmetry written down, discovery errors fail closed", () => {
  const md = spec();
  assert.match(md, /`session\.snapshot` bootstrap \+ `events\.subscribe` push/, "the census upgrade");
  assert.match(md, /\*\*registrations lie\*\*/, "the liveness classifier's rationale");
  assert.match(md, /configured named sessions only/, "the coverage boundary");
  assert.match(md, /Missing = silent gap[\s\S]{0,200}Extra = \*\*class-b default\*\*/, "the under/over asymmetry");
  assert.match(md, /Discovery errors fail closed/, "the error case");
  assert.match(md, /herdr restart is a supervision event, not an authority event/, "the restart posture");
  assert.match(md, /\*\*supervision only\*\* — stated honestly/, "Chief downtime's honest loss statement");
});

test("backfill custody split: sandbox direct, host panes through the proxy, fail-closed reads", () => {
  const md = spec();
  assert.match(md, /`chief\.backfill`/, "the on-demand read method");
  assert.match(md, /an unreadable or out-of-allowlist path returns an error, never a guess/, "backfill is fail-closed");
});

test("upstream asks: the four §8.4 asks recorded as the durable set", () => {
  const md = spec();
  assert.match(md, /Enumerate named sessions\/machines/, "ask 1 (G2 boundary confirmed)");
  assert.match(md, /report to command tokens/, "ask 2");
  assert.match(md, /Provenance visibility/, "ask 3");
  assert.match(md, /two-source arbitration/, "ask 4");
});

test("owner-ratified generalizations are recorded with their rationale and residuals", () => {
  const md = spec();
  assert.match(md, /## 10\. Owner-ratified generalizations \(2026-11-02/, "the ratification section exists");
  assert.match(md, /10\.1 The process-start discriminator is portable/, "generalization 1 named");
  assert.match(md, /`ps -o lstart=` \(`LC_ALL=C`\) \+ `sysctl kern\.boottime`/, "the macOS mechanism");
  assert.match(md, /same-second pid reuse/, "the precision residual stated");
  assert.match(md, /10\.2 The class-b confirm originates proxy-proposed → driver-rendered/, "generalization 2 named");
  assert.match(md, /inert with the current ref/, "the literal reading's inertness stated");
  assert.match(md, /ratified in session before implementation/, "the ratification order is explicit");
});

test("acceptance criteria reprise the ticket's eight, including the two mandated reconcile cases", () => {
  const md = spec();
  assert.match(md, /## 9\. Acceptance criteria/, "the matrix has a home");
  assert.match(md, /forged Chief-side grant fails \(Chief-state-alone is not a gate\)/, "custody criterion");
  assert.match(md, /nonce replay \+ sequence regression rejected/, "replay criterion");
  assert.match(md, /truncated ledger tail fails closed/, "truncation criterion");
  assert.match(md, /revocation dead at the proxy immediately/, "revocation criterion");
  assert.match(md, /per-command pane\+liveness\+path re-check proven/, "per-command criterion");
  assert.match(md, /busy → refuse-not-queue with retryable error/, "channel criterion");
  assert.match(md, /over-enumerated panes default class-b/, "census criterion");
  assert.match(md, /symlinked `~` home layouts keep working/, "canonicalization criterion");
  assert.match(md, /suite green, coverage map \+ complexity baseline updated, nocomments clean/, "repo gates");
});
