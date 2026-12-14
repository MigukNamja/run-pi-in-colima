/**
 * Seam: the AGENTS.md prompt budget (#551).
 *
 * Three checks, deliberately not more:
 *   1. total cap — AGENTS.md measures within the cap in .github/scripts/agents-budget.json (the one place the number lives) (code points, python
 *      len() semantics; bytes are not the unit). Failure carries the measured
 *      count and the overage. The cap only shrinks: agentsbudgetgate.mjs
 *      refuses a rise against the base.
 *   2. pointer targets — every backticked repo path exists and is tracked, and
 *      every docs/…#anchor / cross-file reference resolves. A pointer is only
 *      as good as its target. NOT_A_PATH holds backticked tokens that are not
 *      repo paths (a branch, an owner/repo slug, the never-to-exist spike/);
 *      IGNORED_REFERENCES holds paths the text itself describes as gitignored,
 *      so they are asserted to stay ignored instead of tracked.
 *   3. decision-bearing invariants — a short list of behavioural rules that
 *      must stay represented, each matched loosely by one phrase. Rewording is
 *      free; silence is not.
 *
 * There is NO heading allowlist and NO outline pin. Sections of AGENTS.md may
 * be renamed, merged or split freely — if you merged two sections and this
 * suite went red, the fix is never "re-add the heading": the pin is the
 * budget, the pointer targets and the invariants, not the shape. The merged
 * fixture in the last test proves a merge stays green.
 *
 * No token arithmetic lives here. Characters are exact; tokens depend on the
 * model and tokenizer — the measured cost is recorded in
 * docs/agents/prefill.md, never asserted by a suite.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AGENTS = "AGENTS.md";
const CAP = JSON.parse(readFileSync(resolve(ROOT, ".github/scripts/agents-budget.json"), "utf8")).cap;

const chars = (text) => [...text].length;
const live = () => readFileSync(resolve(ROOT, AGENTS), "utf8");

const tracked = (p) =>
  execFileSync("git", ["ls-files", "--", p], { cwd: ROOT, encoding: "utf8" }).trim().length > 0;

const ignored = (p) => {
  try {
    execFileSync("git", ["check-ignore", "-q", "--", p], { cwd: ROOT });
    return true;
  } catch (e) {
    if (e.status === 1) return false;
    throw e;
  }
};

const overCap = (text) => {
  const measured = chars(text);
  return { measured, over: measured > CAP, overage: Math.max(0, measured - CAP) };
};

const NOT_A_PATH = new Map([
  ["afk/staging", "a branch name, not a repo path"],
  ["MigukNamja/run-pi-in-colima", "a GitHub owner/repo slug, not a repo path"],
  ["spike/", "named as the folder that must never exist — asserted untracked below"],
]);

const IGNORED_REFERENCES = new Map([
  [".scratch/", "the text calls it gitignored — it must stay ignored"],
  ["docs/research/", "the text calls it ignored scratch — it must stay ignored"],
  ["tmp/", "the text calls it ignored scratch — it must stay ignored"],
  [".sandcastle/pi-sessions/", "the text calls it machine-local and gitignored"],
]);

const PATHY = /^[\w@./-]+$/;

const backtickedPaths = (text) =>
  [...new Set([...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((t) => PATHY.test(t) && /[./]/.test(t)))];

const markdownLinks = (text) => [...text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]);

const headingSlug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-");

const anchorsIn = (text) => {
  const set = new Set();
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) set.add(headingSlug(m[1]));
  for (const m of text.matchAll(/<a name="([^"]+)">/g)) set.add(m[1]);
  return set;
};

const splitLink = (target) => {
  const hash = target.lastIndexOf("#");
  return hash > 0 ? [target.slice(0, hash), target.slice(hash + 1)] : [target, null];
};

const trackablePath = (p) =>
  !IGNORED_REFERENCES.has(p) && !NOT_A_PATH.has(p) && existsSync(resolve(ROOT, p)) && tracked(p);

const backtickedPathProblems = (text) => {
  const paths = backtickedPaths(text);
  const ignoredSet = new Set(paths.filter((p) => ignored(p)));
  const trackedSet = new Set(paths.filter(trackablePath));
  return paths.flatMap((p) => {
    if (IGNORED_REFERENCES.has(p)) {
      return ignoredSet.has(p) ? [] : [`"${p}" is described as gitignored but .gitignore no longer matches it`];
    }
    if (NOT_A_PATH.has(p)) return [];
    if (!existsSync(resolve(ROOT, p))) return [`backticked path "${p}" does not exist`];
    return trackedSet.has(p) ? [] : [`backticked path "${p}" exists but is not tracked`];
  });
};

const negativeProblems = () =>
  tracked("spike/")
    ? ['"spike/" must never be tracked — AGENTS.md names it as the folder that must not exist']
    : [];

const linkProblems = (text) => {
  const links = markdownLinks(text)
    .filter((target) => !/^[a-z]+:/i.test(target))
    .map((target) => {
      const [pathPart, anchor] = splitLink(target);
      return { target, pathPart, anchor };
    });
  const targets = [...new Set(links.map((l) => l.pathPart).filter((p) => p.length > 0))];
  const targetTexts = new Map(
    targets.filter((p) => existsSync(resolve(ROOT, p))).map((p) => [p, readFileSync(resolve(ROOT, p), "utf8")]),
  );
  const trackedTargets = new Set(targets.filter((p) => tracked(p)));
  const textAnchors = anchorsIn(text);
  return links.flatMap(({ target, pathPart, anchor }) => {
    if (pathPart.length === 0) {
      return textAnchors.has(target.slice(1)) ? [] : [`link anchor "${target}" has no target in ${AGENTS}`];
    }
    if (!existsSync(resolve(ROOT, pathPart))) return [`link target "${pathPart}" does not exist`];
    if (!trackedTargets.has(pathPart)) return [`link target "${pathPart}" is not tracked`];
    if (anchor && !anchorsIn(targetTexts.get(pathPart)).has(anchor)) {
      return [`link anchor "#${anchor}" has no target in ${pathPart}`];
    }
    return [];
  });
};

const pointerProblems = (text) => [...backtickedPathProblems(text), ...negativeProblems(), ...linkProblems(text)];

const INVARIANTS = [
  { name: "handoff budget (≤2 steps, ~1 minute of human time)", patterns: [/≤2 steps/i] },
  { name: "a handoff proves the step is the human's — the workspace is the host tree mounted rw, so a step \"on their Mac\" is often already done where the agent stands", patterns: [/mounted rw/i, /Prove the step is theirs/i] },
  { name: "advisor trigger counts failure density (one bundle, more than one distinct root cause)", patterns: [/more than one distinct root cause/i] },
  { name: "HITL decision prompts lead with a plain-language framing before options", patterns: [/plain-language framing/i] },
  { name: "host-tree hygiene: no uncommitted tracked edits left in the host main tree (git status --porcelain self-check)", patterns: [/uncommitted tracked edits/i, /git status --porcelain/i] },
  { name: "ticket commits carry #<n>: subjects", patterns: [/#<n>:/] },
  { name: "exploratory work lives in .scratch/", patterns: [/\.scratch\//i] },
];

const missingInvariants = (text) =>
  INVARIANTS.filter((inv) => !inv.patterns.some((p) => p.test(text))).map((inv) => inv.name);

test("#551 AGENTS.md fits its character budget — the failure carries the measured count and the overage", () => {
  const { measured, over, overage } = overCap(live());
  assert.equal(
    over,
    false,
    `AGENTS.md measures ${measured} chars against the ${CAP}-char budget — ${overage} over (trim the file — the cap does not rise)`,
  );
});

test("#551 every pointer in AGENTS.md resolves — backticked repo paths exist and are tracked, links and anchors hit their targets", () => {
  const problems = pointerProblems(live());
  assert.deepEqual(problems, [], `dead pointers in ${AGENTS}:\n  ${problems.join("\n  ")}`);
});

test("#551 the decision-bearing invariants are still represented — a phrase per rule, not a paragraph, not an outline", () => {
  const missing = missingInvariants(live());
  assert.deepEqual(
    missing,
    [],
    `rules with no representation left in ${AGENTS}: ${missing.join("; ")}`,
  );
});

test("#551 red proof by fixture — text padded past the cap fails the total-cap check", () => {
  const text = live();
  const over = overCap(text + "x".repeat(CAP + 100));
  assert.equal(over.over, true, "a fixture over the cap must fail the total-cap check");
  assert.equal(over.measured, chars(text) + CAP + 100);
  assert.equal(over.overage, chars(text) + 100, "the overage must be the measured count minus the cap");
});

test("#551 red proof by fixture — a re-pointed pointer names the missing path", () => {
  const text = live();
  const pointerAnchor = "docs/agents/prefill.md";
  assert.ok(text.includes(pointerAnchor), "fixture anchor vanished from AGENTS.md — re-point the fixture");
  const problems = pointerProblems(text.split(pointerAnchor).join("docs/agents/prefill-gone.md"));
  assert.ok(
    problems.some((p) => p.includes("docs/agents/prefill-gone.md")),
    `the failure must name the missing path; got: ${JSON.stringify(problems)}`,
  );
});

test("#551 red proof by fixture — dropping one invariant's phrase fails exactly that rule", () => {
  const text = live();
  const advisor = INVARIANTS.find((inv) => inv.name.includes("failure density"));
  assert.ok(advisor, "the failure-density invariant is missing from this suite");
  const match = text.match(advisor.patterns[0]);
  assert.ok(match, "fixture anchor vanished from AGENTS.md — re-point the fixture");
  const dropped = text.replace(match[0], "");
  assert.notEqual(dropped, text);
  assert.deepEqual(
    missingInvariants(dropped),
    [advisor.name],
    `dropping one invariant's phrase must fail exactly that rule; got: ${JSON.stringify(missingInvariants(dropped))}`,
  );
});

test("#551 green proof by fixture — merging two ## sections trips nothing", () => {
  const text = live();
  const heads = [...text.matchAll(/^## .*$/gm)];
  assert.ok(heads.length >= 2, "AGENTS.md must still carry ## sections for the merge fixture");
  const last = heads[heads.length - 1];
  const merged = text.slice(0, last.index) + text.slice(last.index + last[0].length + 1);
  assert.notEqual(merged, text);
  assert.equal(overCap(merged).over, false, "merging two sections must not trip the cap");
  assert.deepEqual(pointerProblems(merged), [], "merging two sections must not break any pointer");
  assert.deepEqual(missingInvariants(merged), [], "merging two sections must not drop an invariant");
});
