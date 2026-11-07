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
  { file: ".sandcastle/.pi/extensions/herdr-agent-state.ts", kind: "leading-header", lines: 64, sha256: "f480c39c2b57dd807a52a04230b5561b3c2da6ddf2216c7b0c9cfc7c97b17a05" },
  { file: ".sandcastle/.pi/extensions/skill-tool.ts", kind: "text", text: "// REPO-OWNED SKILL-TOOL SHIM — source of truth is this repo; host copies are provisioned, never mirrored." },
  { file: "bin/afk.sh", kind: "leading-header", lines: 58, sha256: "b51af8c6f6f725d85f97dbfb41f254eee0e96c175ac5185f29b7151b6f18a513" },
  { file: "bin/afk.sh", kind: "text", text: "#" },
  { file: "bin/init-repo.sh", kind: "leading-header", lines: 133, sha256: "e7599b482c1afd137863c8d4fbc68b214ae5487e83ce42902e1a2e779bd39741" },
  { file: "bin/init-repo.sh", kind: "text", text: "#" },
  { file: "bin/init-repo.sh", kind: "text", text: "# fork-less (#184): the installer now PROVISIONS the fork into" },
  { file: "bin/init-repo.sh", kind: "text", text: "# .sandcastle/.pi/extensions/ from its own checkout when the repo has none" },
  { file: "bin/init-repo.sh", kind: "text", text: "# (bin/lib/interactiveslice.sh §2c-bis) — still never host-mirrored, an" },
  { file: "bin/init-repo.sh", kind: "text", text: "# existing fork never clobbered, a stock copy still refused, a drift from" },
  { file: "bin/init-repo.sh", kind: "text", text: "# the installer's copy warned." },
  { file: "bin/init-repo.sh", kind: "text", text: "# skill-tool.ts is DELIBERATELY ABSENT for the same reason class (#185, the" },
  { file: "bin/init-repo.sh", kind: "text", text: "# #184 pattern): it is repo-owned and provisioned from the installer's own" },
  { file: "bin/init-repo.sh", kind: "text", text: "# checkout when the repo has none (bin/lib/interactiveslice.sh §2c-ter) —" },
  { file: "bin/init-repo.sh", kind: "text", text: "# the repo copy is the source of truth, so a host mirror would silently" },
  { file: "bin/init-repo.sh", kind: "text", text: "# overwrite repo edits. Severity is softer than the fork's: a missing shim" },
  { file: "bin/init-repo.sh", kind: "text", text: "# merely degrades the ported skills to read-fallbacks. prompt-history.ts" },
  { file: "bin/init-repo.sh", kind: "text", text: "# and subagent/ are likewise absent — repo-owned, per §2c-quater (#374)." },
  { file: "bin/init-repo.sh", kind: "text", text: "# AFK slice default: stock tracker + gh snippet" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# afksync_guide_text BRANCH MID_MERGE" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# The recovery guide's full text on STDOUT — the ONE definition of the" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# the console keeps only the header" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# ltrim" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# rtrim" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# trim what the quotes were hiding" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# non-string — the empty_credential class (parse-owner parity)" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# the #113 class — pi rejects the whole file" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# would run per request inside the sandbox" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# literal key — never baked, never copied" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# pi_state_fresh STATEFILE MANIFEST — pi-state freshness predicate: exits 0" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# iff the state file exists AND still holds MANIFEST (the last build saw" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# exactly this host state). A missing state file is NEVER fresh: unknown" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# baked state → forced rebuild (this is how pre-#153 images, the frozen" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# ones the issue is about, get refreshed on first launch). Condition" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# context only — same contract as image_up_to_date." },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# pi_state_write STATEFILE MANIFEST — commits the manifest; the caller's" },
  { file: "bin/lib/interactiveslice.sh", kind: "text", text: "# --- 2c-ter) the repo-owned skill-tool shim: provision, then guard -------------" },
  { file: "bin/lib/interactiveslice.sh", kind: "text", text: "# --- 2c-quater) the repo-owned prompt-history.ts + subagent/ pair: provision, then guard ---" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# Secret-literal gate over the generated launchers (spec §8): generated" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# runner files must never carry key material — they are re-buildable," },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# committed artifacts. bin/afk.sh was gated at its old render site; the" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# render moved here, and the gate follows it (bin/tui.sh joins — strict" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# coverage growth)." },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "# shellcheck source=envcheck.sh" },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "#92): raw (provider, id) pairs," },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "#91): flag a — soft, reported not refused" },
  { file: "bin/lib/tpl/afk.sh.tpl", kind: "leading-header", lines: 58, sha256: "b51af8c6f6f725d85f97dbfb41f254eee0e96c175ac5185f29b7151b6f18a513" },
  { file: "bin/lib/launcherlib.sh", kind: "text", text: "# #242: = form — same contract" },
  { file: "bin/lib/tpl/afk.sh.tpl", kind: "text", text: "#" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# ADR-0010's hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# skips this by design (ADR-0003: the AFK image bakes no extensions — no list" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# to drift)." },
  { file: "bin/tui.sh", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/tui.sh", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/tui.sh", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/tui.sh", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/tui.sh", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/tui.sh", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/tui.sh", kind: "text", text: "# ADR-0010's hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/tui.sh", kind: "text", text: "# skips this by design (ADR-0003: the AFK image bakes no extensions — no list" },
  { file: "bin/tui.sh", kind: "text", text: "# to drift)." },
  { file: "test/e2e/smoke.sh", kind: "leading-header", lines: 30, sha256: "8f3c64c2adeece21808fd938c8a872de061e4463c945005defd0d67afd4e9ad3" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# tag from a crashed run would be silently REUSED by docker, not rebuilt —" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# the freshness check keys on the hash file inside the fixture, which dies" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# with it, so a leftover image must not survive the run)." },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# shellcheck disable=SC1091" },
  { file: "test/e2esmoke.test.mjs", kind: "text", text: "// actionlint's expression lint (no binary in the suite — the same policy as" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# not a continuation line (a logical command traces once, at its start line —" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# which IS counted there). Multi-line quoted strings still count as" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# candidates but cannot trace, so per-file percentages are a LOWER BOUND on" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# executed candidate lines." },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# Every bin/ bash file is measured, including zero-hit ones (0% is signal)." },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# heredoc-opening lines execute but are not counted as candidates — cap" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# covered at total so the percentage can never exceed 100" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# executed-line sets, for diffing/debugging (artifact alongside the table)" },
];

const ALLOWLIST_BY_FILE = new Map();
for (const r of ALLOWLIST) {
  if (!ALLOWLIST_BY_FILE.has(r.file)) ALLOWLIST_BY_FILE.set(r.file, []);
  ALLOWLIST_BY_FILE.get(r.file).push(r);
}

function sha256Hex(s) {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function expectedFindingText(rule) {
  return rule.text.length <= 80 ? rule.text : `${rule.text.slice(0, 79)}…`;
}

function pinnedHeaderMatch(content, r) {
  return hashLinesOf(content, r.lines) === r.sha256;
}

function hashLinesOf(content, lines) {
  return sha256Hex(content.split("\n").slice(0, lines).join("\n"));
}

export function spanAllowlisted(file, content, span) {
  const rules = ALLOWLIST_BY_FILE.get(file);
  if (!rules) return false;
  const full = normText(content.slice(span.start, span.end));
  return rules.some((r) => spanRuleMatches(r, content, span, full));
}

function spanRuleMatches(r, content, span, full) {
  if (r.kind === "text") return full === r.text;
  return span.line <= r.lines && pinnedHeaderMatch(content, r);
}

export function allowlistFilter(findings, contentByFile) {
  return findings.filter((f) => !findingAllowlisted(f, contentByFile));
}

function findingAllowlisted(f, contentByFile) {
  const rules = ALLOWLIST_BY_FILE.get(f.file);
  if (!rules) return false;
  const content = contentByFile.get(f.file);
  if (content === undefined) return false;
  return rules.some((r) => findingRuleMatches(r, f, content));
}

function findingRuleMatches(r, f, content) {
  if (r.kind === "text") return f.normLen === r.text.length && f.text === expectedFindingText(r);
  return f.line <= r.lines && pinnedHeaderMatch(content, r);
}
