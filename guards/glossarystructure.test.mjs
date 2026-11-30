import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const R = (p) => resolve(import.meta.dirname, "..", p);

const glossaryText = readFileSync(R("GLOSSARY.md"), "utf8");
const mapText = readFileSync(R("docs/architecture/domain-map.md"), "utf8");

const TERM = /^\*\*(.+?)\*\* — /;
const ANCHOR = /^<a name="([^"]+)"><\/a>$/;
const NINTH_SECTION = "Repo process and governance";

const ci = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
const slugify = (lead) => lead.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const mapServiceNames = (() => {
  const lines = mapText.split("\n");
  const start = lines.findIndex((l) => l === "## The services");
  assert.ok(start >= 0, "docs/architecture/domain-map.md must carry the '## The services' table — the GLOSSARY sections are pinned to it");
  const names = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) break;
    const m = lines[i].match(/^\| \d+ \| \*\*(.+?)\*\* \|/);
    if (m) names.push(m[1]);
  }
  return names;
})();

const blocks = glossaryText.split(/\n\n/);
const termBlocks = blocks.filter((p) => TERM.test(p));
const headings = glossaryText
  .split("\n")
  .filter((l) => l.startsWith("## "))
  .map((l) => l.replace(/^## /, "").trim());

const sectionWalk = (() => {
  const orphanTerms = [];
  const bySection = new Map(headings.map((h) => [h, []]));
  let current = null;
  for (const p of blocks) {
    if (p.startsWith("## ")) {
      current = p.split("\n")[0].replace(/^## /, "").trim();
      continue;
    }
    const m = p.match(TERM);
    if (!m) continue;
    if (current === null) orphanTerms.push(m[1]);
    else bySection.get(current).push(m[1]);
  }
  return { orphanTerms, bySection };
})();

const FROZEN_TERMS = [
  "AFK agent",
  "AFK doctor (#355)",
  "AFK image",
  "AFK marker",
  "AFK queue loop (#260)",
  "AFK run-end report",
  "AFK single-flight lock",
  "AFK slice", "AFK stop file (#855)", "AFK_HUMAN_ONLY (#867)",
  "agent outbox (#356)",
  "ambient env fallback (#334)",
  "artifact pin (#316)",
  "blocking / blocked_by (issue dependency)",
  "build-if-needed (#283)",
  "census freeze (#168)",
  "channel marker",
  "channel token",
  "child ticket",
  "claim (ticket)",
  "close-implies-merged (#260)",
  "config staging",
  "container probe (#602)",
  "copied provider set",
  "coverage basis",
  "coverage capture (boundary, #654)",
  "credential proxy (network-boundary credential injection)",
  "credential-proxy store (stage 1)",
  "decision record",
  "declared scope (#676)",
  "declared-name forward (#337)",
  "declared-red launch (#627)",
  "decorated AFK log",
  "degraded-mode ladder",
  "deploy-key asset set",
  "deploy-key rotation",
  "domain",
  "domain map",
  "dual-path session mapping",
  "echelon (#917)",
  "egress deny (#568)",
  "egress logging proxy (#1015)",
  "end-of-run sync (#188)",
  "ephemeral shared agent location",
  "ephemeral shared human location",
  "error frame",
  "forwardable vocabulary (#347)",
  "frontier query",
  "gated reconcile merge (#267)",
  "GitHub read-write sidecar (#1010)",
  "GitHub route (#987)",
  "GLOSSARY-MAP.md",
  "health scoping (#513)",
  "held frame",
  "herdr broker addressing",
  "host baseline (#601)",
  "host deploy key",
  "host full system test",
  "host-side minting",
  "host-tree hygiene (#190)",
  "image ownership (#628)",
  "in-container restore",
  "inbound buffer cap",
  "interactive image",
  "interactive slice",
  "key gate",
  "keyless provider",
  "keyless sentinel",
  "landing-candidate verification (#604)",
  "last log",
  "legacy credential mode (loud, #334)",
  "Lima user-mode network gateway",
  "llmproxy (per-run proxy sidecar)",
  "loopback translation",
  "main-red repair run (#606)",
  "margin",
  "merge-blocked bug (#267)",
  "model reference",
  "model-traffic plane separation",
  "narrow broker",
  "nightly main-red check (#1200)",
  "Obsidian sidecar (#1012)",
  "parameterization pass", "parked strand (#710)",
  "peerapi listener",
  "per-pane agent slot",
  "pi-state freshness gate (#153)",
  "pi-work conditional unset (#334)",
  "pin-freshness notice (#498)",
  "pinned render",
  "pinned render (#153)",
  "plain-language framing",
  "platform package",
  "probe differential (#602)",
  "probe-red repair run (#627)",
  "provider key name",
  "provider-key refusal (proxy-mode forward sweep, #334)",
  "push-straggler check (#260)",
  "quiescent handover",
  "recovery rebind",
  "regeneration parity guard (#270)",
  "report-class call",
  "required key set",
  "resolve (ticket)",
  "restore argv",
  "run-capture pipeline (afkrunlog.sh, #287)",
  "run-path egress probe (#894)",
  "sandbox credential, repo-scoped",
  "sandbox-id file",
  "scaffold",
  "scheduler pin",
  "seam",
  "secret-shape matcher",
  "selection snapshot (#258)",
  "sentinel",
  "service contract",
  "session silence budget (#670)",
  "single provisioning",
  "single-context vs multi-context repo",
  "stop-path holder",
  "sub-domain",
  "suite guard seam",
  "suite heartbeat",
  "suite supervisor",
  "suite telemetry",
  "system",
  "system-full",
  "system-min",
  "tailnet name label (#242)",
  "tailscale ephemeral node",
  "tailscaled userspace networking",
  "template",
  "token scope class",
  "touched-file floor (#682)",
  "triage role",
  "umbrella ticket (#876)",
  "vault-style issuance",
  "vendored patch (#258)",
  "version-keyed cache (#564)",
  "vito cezar image (#1067)",
  "vito cezar launcher (#1068)",
  "vito proxy grant (#1062)",
  "vito proxy unbound default (#1062)",
  "vito tools manifest (`tools.list`)",
  "waiver (container-only, #602)",
  "wayfinder label",
  "wayfinder map",
];

test("#362 the GLOSSARY's ## headings are the domain map's services in map order, then Repo process and governance", () => {
  assert.deepEqual(headings, [...mapServiceNames, NINTH_SECTION]);
});

test("#362 every term paragraph sits under a ## section", () => {
  assert.deepEqual(
    sectionWalk.orphanTerms,
    [],
    `term paragraphs above the first ## section: ${JSON.stringify(sectionWalk.orphanTerms)}`,
  );
});

test("#362 every term carries exactly one rule-conformant anchor directly above it and the anchors are unique", () => {
  const anchorLines = glossaryText.split("\n").filter((l) => ANCHOR.test(l));
  assert.equal(
    anchorLines.length,
    termBlocks.length,
    `anchor lines (${anchorLines.length}) must equal term paragraphs (${termBlocks.length})`,
  );
  const slugs = anchorLines.map((l) => l.match(ANCHOR)[1]);
  assert.equal(new Set(slugs).size, slugs.length, "anchor slugs must be unique");
  const problems = [];
  for (let i = 1; i < blocks.length; i++) {
    const m = blocks[i].match(TERM);
    if (!m) continue;
    const am = blocks[i - 1].match(ANCHOR);
    if (!am) {
      problems.push(`${m[1]}: the block above is not an anchor line`);
      continue;
    }
    const expected = slugify(m[1]);
    if (am[1] !== expected) problems.push(`${m[1]}: anchor ${am[1]} does not match slug ${expected}`);
  }
  assert.deepEqual(problems, []);
});

test("#362 every internal (#slug) link resolves to an anchor in the file", () => {
  const anchors = new Set(
    glossaryText
      .split("\n")
      .filter((l) => ANCHOR.test(l))
      .map((l) => l.match(ANCHOR)[1]),
  );
  const links = [...glossaryText.matchAll(/\]\(#([^)\s]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 4, "the file's four pre-existing internal links must survive the regrouping");
  const dead = [...new Set(links.filter((l) => !anchors.has(l)))];
  assert.deepEqual(dead, [], `internal links with no anchor target: ${JSON.stringify(dead)}`);
});

test("#362 the term set is frozen — adding, renaming or trimming a term is a deliberate line edit recorded on the ticket", () => {
  const leads = termBlocks.map((p) => p.match(TERM)[1]).sort(ci);
  assert.deepEqual(leads, FROZEN_TERMS);
});

test("#362 each of the eight sections holds at least one term", () => {
  assert.equal(headings.length, 8, "expected eight ## sections");
  const empty = headings.filter((h) => sectionWalk.bySection.get(h).length === 0);
  assert.deepEqual(empty, [], `empty sections: ${JSON.stringify(empty)}`);
});
