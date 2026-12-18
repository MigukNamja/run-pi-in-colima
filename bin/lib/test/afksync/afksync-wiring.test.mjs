import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AFK_SHIPGATE, COMMITTED_LAUNCHER, LIB, MANIFEST, POSTRUN, RUNLOG, TPL } from "./afksync-helpers.mjs";

test("#676 the pre-night landing notice is advisory on the launch path: guarded, fail-soft, and never a refusal", () => {
  const src = readFileSync(LIB, "utf8");
  const start = src.indexOf("afksync_queue_scope_note() {");
  assert.ok(start > 0, "the notice has its own function");
  const fn = src.slice(start, src.indexOf("afksync_preflight() {", start));
  assert.match(fn, /\[\[ -f afk-run\/src\/scopenotice\.mjs \]\] \|\| return 0/, "no module, no notice — a scaffolded repo without afk-run/ stays silent");
  assert.match(fn, /scopenotice\.mjs --root \. 2>\/dev\/null\)" \|\| return 0/, "the notice's own failure is never the launch's");
  assert.doesNotMatch(fn, /\bdie\b/, "it never refuses: AFK mode has nobody at the terminal to answer");
  assert.match(fn, />&2/, "stderr is the console surface the filter admits");
  assert.match(
    src.slice(src.indexOf("afksync_preflight() {")),
    /afksync_scope_note\n  afksync_queue_scope_note\n/,
    "the preflight runs it after the branch scope note, so both advisories precede the night"
  );
});

test("#255: the launch-time title fetch requests the same superset the pick query sees (--limit 100; gh's silent default is 30)", () => {
  for (const [name, path] of [["the committed launcher", COMMITTED_LAUNCHER], ["the launcher template", TPL]]) {
    const src = readFileSync(path, "utf8");
    assert.match(
      src,
      /gh issue list --state open --label ready-for-agent --limit 100 --json number,title/,
      `${name}: afklog_fetch_titles caps explicitly at 100 — without --limit gh silently caps at 30, and beyond that every banner outside the truncated map degrades to [title unresolved] even though the mechanism works`,
    );
    assert.doesNotMatch(
      src,
      /gh issue list --state open --label ready-for-agent --json number,title/,
      `${name}: no bare uncapped fetch remains`,
    );
  }
});

let launcherSrcCache;
function launcherSrc() {
  launcherSrcCache ??= { tpl: readFileSync(TPL, "utf8"), runlog: readFileSync(RUNLOG, "utf8"), postrun: readFileSync(POSTRUN, "utf8") };
  return launcherSrcCache;
}

test("launcher wiring: the tpl sources the recovery, run-capture and post-run modules and dropped the exec", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /source bin\/lib\/afksync\.sh/, "the launcher must source the recovery module");
  assert.match(tpl, /source bin\/lib\/afkrunlog\.sh/, "the launcher must source the run-capture module (#287)");
  assert.match(tpl, /source bin\/lib\/afkpostrun\.sh/, "the launcher must source the post-run phase module (#2205)");
  assert.match(tpl, /afk_post_run "\$AFKLOG" "\$ERRCAP" "\$RC"/, "the body delegates the whole post-run outcome sequence to the phase (#2205) — the body keeps preflight-then-run orchestration");
  assert.doesNotMatch(tpl, /^exec npx /m, "the exec must be gone — there must be a post-run moment (#162)");
  assert.match(tpl, /npx --offline --no tsx \.sandcastle\/main\.mts/, "the run itself is unchanged");
});

test("launcher wiring: the run is delegated to the modules — the decorated run and the title map fetched at launch", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /afk_run_logged "\$AFKLOG" "\$AFKLOG_AWK" "\$AFKLOG_TITLEMAP"/, "the launcher delegates the decorated run to the module (#287) — policy (titles, reconcile, exit short-circuit) stays launch-side");
  assert.match(tpl, /afklog_fetch_titles "\$AFKLOG_TITLEMAP"/, "the map is fetched at launch (best-effort, watchdog-bounded) — the decorator's BEGIN reads it");
});

test("launcher wiring: both chains tee their fd to the capture file and run the run-log decorator", () => {
  const { runlog } = launcherSrc();
  assert.match(runlog, /afkrunlog_chain\(\) \{\n  tee -a "\$AFKRUNLOG_ERRCAP"/, "the shared chain tees to the capture file (the decorator may follow in the chain — #179)");
  assert.match(runlog, /exec 7> >\(afkrunlog_chain;[^]*exec 8> >\(afkrunlog_chain >&2/, "stdout and stderr both run the shared chain from process substitutions on explicit descriptors the launcher shell owns and waits — the numbers are literals because macOS /bin/bash 3.2 has no {var}> allocation (#2144), and stdout is captured too, the incident transcript never established which fd the wall lands on");
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v titlemap="\$titlemap" -f "\$awkawk"/, "both chains run the run-log decorator with the tracker title map (#179, #193) — raw capture first, decorated terminal/log last; the -W resolution keeps the chains live on mawk (#253)");
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v mode=select -v titlemap="\$titlemap" -f "\$awkawk"/, "the select-mode tail loads the map too (#193) — same flush resolution (#253)");
});

test("launcher wiring: exactly four console stages, wired with the awk flush resolution resolved at source", () => {
  const { runlog } = launcherSrc();
  assert.match(runlog, /awk \$AFKRUNLOG_AWK_W -v mode=console -f "\$awkawk"/, "the console filter stage (#263) is wired with the same flush resolution");
  assert.equal((runlog.match(/-v mode=console/g) ?? []).length, 3, "exactly three console stages: the shared stdout/stderr chain, per-run-log tail, sink echo");
  assert.match(runlog, /AFKRUNLOG_AWK_W="\$\{AFKRUNLOG_AWK_W-\}"\nif \[\[ -z "\$AFKRUNLOG_AWK_W" \]\] && _rl_probe_err="\$\(awk -W interactive 'BEGIN\{exit 0\}' <\/dev\/null 2>&1\)" && \[\[ -z "\$_rl_probe_err" \]\]; then/, "the module resolves the awk flush behavior at source (env-overridable) — mawk holds pipe output until EOF even with fflush() (#253); the flag is adopted only when the probe is silent AND exits 0 — gawk warns on the mawk-style flag yet exits 0, and that warning must never reach the launcher's stderr (#322)");
});

test("launcher wiring: the child's exit code is captured and preserved exactly, and interrupts pass through quietly skipping the scan", () => {
  const { tpl, postrun } = launcherSrc();
  assert.match(tpl, /RC=\$\?/, "the child's exit code is captured");
  assert.match(tpl, /exit "\$RC"/, "the child's exit code is preserved exactly");
  assert.match(postrun, /"\$rc" -eq 130 \|\| "\$rc" -eq 143/, "interrupts pass through quietly (#2205: the phase owns the sequence)");
  assert.match(postrun, /afkrunlog_cleanup/, "the signal path calls the module's cleanup (#287) — the launcher no longer rm -rf's a scratch dir it does not own");
  assert.ok(postrun.indexOf("-eq 130") < postrun.indexOf("afksync_scan"), "interrupts must skip the scan");
});

test("launcher wiring: the recovery scan sits outside any exit gate, its match prints the guide and keeps the capture", () => {
  const { postrun, runlog } = launcherSrc();
  assert.match(postrun, /sync_branch="\$\(afksync_scan "\$capture"\)"/);
  assert.doesNotMatch(postrun, /-ne 0 ; then\s*\n\s*if sync_branch/, "the scan must not sit inside a non-zero-exit gate");
  assert.match(postrun, /afksync_guide "\$sync_branch" "\$mid" "\$log"/, "a match prints the guide — the full text appends to the human log, the console keeps the 1-line header (#263)");
  assert.match(postrun, /captured run output kept at \$capture/, "a match KEEPS the capture and names it — evidence, not litter");
  assert.match(runlog, /rm -rf "\$AFKRUNLOG_WORK"/, "the capture dir is cleaned up when nothing matched (#287: the module owns the scratch dir)");
});

test("launcher wiring: the mid-merge bit is computed live and a non-sync failure gets the one-line finish signal", () => {
  const { postrun } = launcherSrc();
  assert.match(postrun, /git rev-parse -q --verify MERGE_HEAD/, "the mid-merge bit is computed live by the phase (#2205)");
  assert.match(postrun, /AFK run finished — exit \$rc \(details: \$log\)/, "a non-sync failure gets the one-line finish signal (#263 — the only catch-all console line, printed only when RC≠0)");
});

test("launcher wiring: the reconciliation note is wired best-effort, ordered after the base pin and before the start line", () => {
  const { tpl } = launcherSrc();
  assert.match(tpl, /if ! _recnote="\$\(afkreport_reconcile "\$AFKREPORT_HOSTBRANCH" "\$AFKLOG"\)"; then\n  warn "afkreport_reconcile failed/, "the reconciliation note is wired best-effort and names what the run loses when it fails (#262, #2090)");
  assert.ok(tpl.indexOf("afkreport_reconcile") > tpl.indexOf("afkreport_pin_base"), "the reconciliation runs after the base pin (#262)");
  assert.ok(tpl.indexOf("afkreport_reconcile") < tpl.indexOf("AFK run starting"), "the note precedes the start line — it is about the prior run (#262)");
});

test("launcher wiring: the #218 runtime-module die is pinned in the shipped file (literal form)", () => {
  const { tpl } = launcherSrc();
  assert.match(
    tpl,
    /\[\[ -f \.sandcastle\/afklock\.mjs && -f \.sandcastle\/afksync\.mjs \]\] \|\| die "AFK runtime modules missing \(\.sandcastle\/afklock\.mjs \/ \.sandcastle\/afksync\.mjs\) — run bin\/init-repo\.sh to provision\."/,
    "the #218 runtime-module die must be pinned in the shipped file (the sentence is a literal since #1405 — the launcher is a copied shipped file, not a render)",
  );
});

test("committed launcher carries the same tail (regenerated, not hand-edited)", () => {
  const committed = readFileSync(COMMITTED_LAUNCHER, "utf8");
  const tpl = readFileSync(TPL, "utf8");
  const tplTail = tpl.slice(tpl.indexOf("source bin/lib/afksync.sh"));
  const committedTail = committed.slice(committed.indexOf("source bin/lib/afksync.sh"));
  const rendered = tplTail.replaceAll("__PROVIDER_KEY_NAMES__", "GREENPT_API_KEY TENSORX_API_KEY");
  assert.equal(committedTail, rendered);
  assert.ok(
    committed.includes(`[[ -f .sandcastle/afklock.mjs && -f .sandcastle/afksync.mjs ]] || die "AFK runtime modules missing (.sandcastle/afklock.mjs / .sandcastle/afksync.mjs) — run bin/init-repo.sh to provision."`),
    "the committed launcher must carry the #218 runtime-module die (literal sentence)",
  );
});

test("manifest + writer in lockstep (the #161 lesson): the list IS the writer now (#152 C1)", () => {
  const manifest = readFileSync(MANIFEST, "utf8");
  assert.match(manifest, /"bin\/lib\/afksync\.sh"/, "the shipped set must list the module");
  const slice = readFileSync(AFK_SHIPGATE, "utf8");
  assert.match(slice, /shipmanifest_ship "\$SCRIPT_DIR"/, "the ship step must write the set via the module (a manifest entry without a writer is structurally impossible now)");
});
