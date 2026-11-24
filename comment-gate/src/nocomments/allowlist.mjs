/**
 * allowlist.mjs — the load-bearing-comment allowlist and its matchers.
 *
 * Load-bearing comments the phase-2 strip keeps (issue #278): usage headers
 * consumed via awk $0, the herdr repo-owned-fork contract header, the e2e
 * smoke header, and single markers the pilot verified as pinned by tests or
 * render-parity. leading-header rules tolerate the block ONLY while its
 * sha256 matches the pin — any edit (growth included) re-flags the lines and
 * forces a conscious re-pin. text rules carry one full normalized comment
 * span; a finding matches only when its normalized length equals the rule
 * (clip reconstruction is deterministic), so no prefix family can grow
 * under a long rule. Applied in every check mode and in fix span selection;
 * the owner test pins the data against the live tree (comment-gate/test/nocomments.test.mjs).
 */

import { createHash } from "node:crypto";
import { normText } from "./spans.mjs";

const ALLOWLIST = [
  { file: ".sandcastle/.pi/extensions/herdr-agent-state.ts", kind: "leading-header", lines: 66, sha256: "01f0118033515256813b0e7b1be34af32c50bff4cb4e89ee89fee5f837585896" },
  { file: ".sandcastle/.pi/extensions/skill-tool.ts", kind: "text", text: "// REPO-OWNED SKILL-TOOL SHIM — source of truth is this repo; host copies are provisioned, never mirrored." },
  { file: "bin/afk.sh", kind: "leading-header", lines: 22, sha256: "533d181aa506a5a192d000512d6847463183858ac5f0506128aab32005e98160" },
  { file: "bin/afk.sh", kind: "text", text: "#" },
  { file: "bin/init-repo.sh", kind: "text", text: "#" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# fork-less (#184): the installer now PROVISIONS the fork into" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# .sandcastle/.pi/extensions/ from its own checkout when the repo has none" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# (bin/lib/slice/interactiveslice.sh §2c-bis) — still never host-mirrored, an" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# existing fork never clobbered, a stock copy still refused, a drift from" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# the installer's copy warned." },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# skill-tool.ts is DELIBERATELY ABSENT for the same reason class (#185, the" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# #184 pattern): it is repo-owned and provisioned from the installer's own" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# checkout when the repo has none (bin/lib/slice/interactiveslice.sh §2c-ter) —" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# the repo copy is the source of truth, so a host mirror would silently" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# overwrite repo edits. Severity is softer than the fork's: a missing shim" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# merely degrades the ported skills to read-fallbacks. prompt-history.ts" },
  { file: "bin/lib/initrepolib/payload.sh", kind: "text", text: "# and subagent/ are likewise absent — repo-owned, per §2c-quater (#374)." },
  { file: "bin/init-repo.sh", kind: "text", text: "# AFK slice default: stock tracker + gh snippet" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# afksync_guide_text BRANCH MID_MERGE" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# The recovery guide's full text on STDOUT — the ONE definition of the" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# the console keeps only the header" },
  { file: "bin/lib/envchecklib/value.sh", kind: "text", text: "# ltrim" },
  { file: "bin/lib/envchecklib/value.sh", kind: "text", text: "# rtrim" },
  { file: "bin/lib/envchecklib/value.sh", kind: "text", text: "# trim what the quotes were hiding" },
  { file: "bin/lib/envchecklib/agreement.sh", kind: "text", text: "# non-string — the empty_credential class (parse-owner parity)" },
  { file: "bin/lib/envchecklib/agreement.sh", kind: "text", text: "# the #113 class — pi rejects the whole file" },
  { file: "bin/lib/envchecklib/agreement.sh", kind: "text", text: "# would run per request inside the sandbox" },
  { file: "bin/lib/envchecklib/agreement.sh", kind: "text", text: "# literal key — never baked, never copied" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# pi_state_fresh STATEFILE MANIFEST — pi-state freshness predicate: exits 0" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# iff the state file exists AND still holds MANIFEST (the last build saw" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# exactly this host state). A missing state file is NEVER fresh: unknown" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# baked state → forced rebuild (this is how pre-#153 images, the frozen" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# ones the issue is about, get refreshed on first launch). Condition" },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# context only — same contract as image_up_to_date." },
  { file: "bin/lib/image/imagebuildlib/pistate.sh", kind: "text", text: "# pi_state_write STATEFILE MANIFEST — commits the manifest; the caller's" },
  { file: "bin/lib/slice/interactiveslicelib/provision.sh", kind: "text", text: "# --- 2c-ter) the repo-owned skill-tool shim: provision, then guard -------------" },
  { file: "bin/lib/slice/interactiveslicelib/provision.sh", kind: "text", text: "# --- 2c-quater) the repo-owned prompt-history.ts + subagent/ pair: provision, then guard ---" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# Secret-literal gate over the generated launchers (spec §8): generated" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# runner files must never carry key material — they are re-buildable," },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# committed artifacts. bin/afk.sh was gated at its old render site; the" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# render moved here, and the gate follows it (bin/tui.sh joins — strict" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# coverage growth)." },
  { file: "bin/lib/slice/tpl/afk.sh.tpl", kind: "leading-header", lines: 22, sha256: "533d181aa506a5a192d000512d6847463183858ac5f0506128aab32005e98160" },
  { file: "bin/lib/slice/tpl/afk.sh.tpl", kind: "text", text: "#" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# The hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# skips this by design (the AFK image bakes no extensions — no list" },
  { file: "bin/lib/slice/tpl/tui.sh.tpl", kind: "text", text: "# to drift)." },
  { file: "bin/tui.sh", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/tui.sh", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/tui.sh", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/tui.sh", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/tui.sh", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/tui.sh", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/tui.sh", kind: "text", text: "# The hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/tui.sh", kind: "text", text: "# skips this by design (the AFK image bakes no extensions — no list" },
  { file: "bin/tui.sh", kind: "text", text: "# to drift)." },
  { file: "bin/lib/slice/tpl/gitcred.sh.tpl", kind: "leading-header", lines: 8, sha256: "2d201a0bd2d622af82e791838e7b0bbcca76c5205c5efad3e835dba29ed7f942" },
  { file: "bin/lib/slice/tpl/hold.sh.tpl", kind: "leading-header", lines: 10, sha256: "e41ded3e31c63e2e847287a28f82009e6240fa4be9cdb0ab75f1fbf821695915" },
  { file: "bin/lib/slice/tpl/hold.sh.tpl", kind: "text", text: "# The hold must be interruptible: wait returns the moment a trapped" },
  { file: "bin/lib/slice/tpl/hold.sh.tpl", kind: "text", text: "# signal arrives, while a foreground sleep would defer the trap until" },
  { file: "bin/lib/slice/tpl/hold.sh.tpl", kind: "text", text: "# it exits. As PID 1 this shell also reaps adopted orphans (e.g. a" },
  { file: "bin/lib/slice/tpl/hold.sh.tpl", kind: "text", text: "# killed tailscaled), keeping the ts-trial pidfile guard honest (#225)." },
  { file: "bin/lib/slice/tpl/piwork.sh.tpl", kind: "leading-header", lines: 7, sha256: "5b1b8a1d354d9491ade81f58adc92f9b257f465294dc3dde9f36741f54011a1d" },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "leading-header", lines: 11, sha256: "5701f0f9e675026812e05fb6835b959a9d992016aec6a4e0a9bafe1db87134e4" },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "text", text: "# A zombie is DEAD (#225): on a PID 1 that never reaps (the pre-#225 CMD" },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "text", text: "# was sleep) a killed daemon lingers as a Z entry that kill -0 accepts -" },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "text", text: "# every graceful wait burned its full loop (measured 5.2s vs 0.2s live)" },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "text", text: "# and a start after a daemon crash false-positived \"already running\"." },
  { file: "bin/lib/slice/tpl/tstrial.sh.tpl", kind: "text", text: "# Cutting at the first \")\" is safe: the comm check above pinned the name." },
  { file: "test/e2e/smoke.sh", kind: "leading-header", lines: 30, sha256: "c5c75c3f648777c4c7c7301b34f5896ee4f1098db47bce8ab8630475b2634f74" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# tag from a crashed run would be silently REUSED by docker, not rebuilt —" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# the freshness check keys on the hash file inside the fixture, which dies" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# with it, so a leftover image must not survive the run)." },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# shellcheck disable=SC1091" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# not a continuation line (a logical command traces once, at its start line —" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# which IS counted there). Multi-line quoted strings still count as" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# candidates but cannot trace, so per-file percentages are a LOWER BOUND on" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# executed candidate lines." },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# Every bin/ bash file is measured, including zero-hit ones (0% is signal)." },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# heredoc-opening lines execute but are not counted as candidates — cap" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# covered at total so the percentage can never exceed 100" },
  { file: "harness/lib/bashcov.sh", kind: "text", text: "# executed-line sets, for diffing/debugging (artifact alongside the table)" },
];

const ALLOWLIST_BY_FILE = new Map();
for (const r of ALLOWLIST) {
  if (!ALLOWLIST_BY_FILE.has(r.file)) ALLOWLIST_BY_FILE.set(r.file, []);
  ALLOWLIST_BY_FILE.get(r.file).push(r);
}

function hashLinesOf(content, lines) {
  return createHash("sha256").update(content.split("\n").slice(0, lines).join("\n"), "utf8").digest("hex");
}

export function spanAllowlisted(file, content, span) {
  const rules = ALLOWLIST_BY_FILE.get(file);
  if (!rules) return false;
  const full = normText(content.slice(span.start, span.end));
  return rules.some((r) => {
    if (r.kind === "text") return full === r.text;
    return span.line <= r.lines && hashLinesOf(content, r.lines) === r.sha256;
  });
}

export function allowlistFilter(findings, contentByFile) {
  return findings.filter((f) => {
    const rules = ALLOWLIST_BY_FILE.get(f.file);
    if (!rules) return true;
    const content = contentByFile.get(f.file);
    if (content === undefined) return true;
    return !rules.some((r) => {
      if (r.kind === "text") return f.normLen === r.text.length && f.text === (r.text.length <= 80 ? r.text : `${r.text.slice(0, 79)}…`);
      return f.line <= r.lines && hashLinesOf(content, r.lines) === r.sha256;
    });
  });
}
