import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { maskJs } from "../assertionslib/mask.mjs";
import { UnparsableError } from "../assertionslib/lexcore.mjs";
import { readHeadFile } from "../assertionslib/tables.mjs";
import { findAssertions } from "./calls.mjs";
import { collectBindings } from "./bindings.mjs";
import { classifyCondition } from "./rules.mjs";
import { decodeSidePath, pinnedDiffArgs } from "../../../comment-gate/src/nocomments/git.mjs";

const CODE = /\.(mjs|cjs|js)$/;
const VACUOUS_MIN = 3;
const VACUOUS_SHARE = 0.5;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const DIFF_MAX_BUFFER = 256 * 1024 * 1024;
const HEAD_SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const FILE_HEADER_START_RE = /^diff --git /;
const ADDED_HEADER_RE = /^\+\+\+ (.*)$/;

function trackHunk(out, raw, state) {
  assert(typeof raw === "string", `trackHunk reads ${typeof raw} as one line of the diff, and runPadding hands it the split of git's own output`);
  if (FILE_HEADER_START_RE.test(raw)) {
    state.file = null;
    return;
  }
  if (raw === "+++ /dev/null") {
    state.file = null;
    state.line = null;
    return;
  }
  const header = raw.match(ADDED_HEADER_RE);
  const file = header === null ? null : decodeSidePath(header[1], "b/");
  if (file !== null) {
    state.file = file;
    state.line = null;
    out.set(file, new Set());
    return;
  }
  const h = HUNK.exec(raw);
  if (h) {
    state.line = Number(h[1]);
    return;
  }
  if (!raw.startsWith("+")) return;
  assert(typeof state.file === "string", `trackHunk read the added line ${JSON.stringify(raw)} under no readable "+++ b/<path>" header, so the assertions on it would be judged nowhere and the run would report a clean verdict over a file it never registered (#2146: a path git C-quotes because core.quotePath is at its default, a name padded with a trailing TAB, or a config that rewrites the prefix)`);
  assert(Number.isInteger(state.line), `trackHunk counted an added line at ${state.line}, which is not a line number, so the assertion it records lands on a line the diff never touched`);
  out.get(state.file).add(state.line);
  state.line += 1;
}

export function addedLines(diffText) {
  assert(typeof diffText === "string", `addedLines reads ${typeof diffText} as the -U0 diff of the commits under review, and there is no diff to walk`);
  const out = new Map();
  const state = { file: null, line: null };
  for (const raw of diffText.split("\n")) trackHunk(out, raw, state);
  for (const [path, lines] of out) {
    for (const line of lines) {
      assert(line >= 1, `addedLines recorded line ${line} of ${path} as added, and a line number below 1 means the hunk header did not parse, so real assertions are judged against the wrong lines`);
    }
  }
  return out;
}

function inScope(path, src, lines) {
  assert(typeof src === "string", `inScope masks ${typeof src} of ${path} to keep an "assert" inside a string from counting as a call`);
  assert(lines instanceof Set, `inScope keeps the assertions on the lines of ${path} the diff added, and it filters them by a set of ${typeof lines}`);
  if (!CODE.test(path) || !lines.size) return [];
  let masked;
  try {
    masked = maskJs(src);
  } catch (e) {
    if (!(e instanceof UnparsableError)) throw e;
    throw new Error(`${path} could not be masked, so its added assertions were judged nowhere: ${e.message}`);
  }
  const found = findAssertions(masked);
  return found.filter((a) => lines.has(a.line));
}

function judge(src, calls, bindings) {
  assert(Array.isArray(calls), `judge classifies ${typeof calls} assertions, which findAssertions returns for the lines the diff added`);
  const out = calls.map((call) => {
    const cond = src.substring(call.from, call.to).trim();
    return { line: call.line, cond, verdict: classifyCondition(cond, bindings) };
  });
  assert(out.length === calls.length, `judge produced ${out.length} verdicts for the ${calls.length} assertions it was given, and collect counts its share over exactly those`);
  return out;
}

function collect(added, headSha) {
  assert(added instanceof Map, `collect reads ${typeof added} as the { path -> added lines } map addedLines built, and it walks that map to read each file's blob at the head under review`);
  assert(typeof headSha === "string" && headSha !== "", `collect reads the blob of every added path at ${JSON.stringify(headSha)}, and an empty half of that spec is a different git object — the index — not the commit the diff came from`);
  const findings = [];
  let total = 0;
  let vacuous = 0;
  for (const [path, lines] of added) {
    if (!lines.size) continue;
    const src = readHeadFile(headSha, path);
    const calls = inScope(path, src, lines);
    if (!calls.length) continue;
    const verdicts = judge(src, calls, collectBindings(src));
    for (const v of verdicts) {
      total += 1;
      if (v.verdict === "vacuous") vacuous += 1;
      if (v.verdict === "static") findings.push({ path, line: v.line, cond: v.cond });
    }
  }
  const counted = { findings, total, vacuous };
  assert(counted.vacuous <= counted.total, `collect counted ${counted.vacuous} vacuous assertions out of ${counted.total} it found, and the share report prints would go past 100%`);
  return counted;
}

function shareRefused(vacuous, total) {
  assert(Number.isInteger(vacuous) && vacuous >= 0, `shareRefused was given ${vacuous} vacuous assertions; a count below zero refuses no one`);
  assert(Number.isInteger(total) && total >= 0, `shareRefused divides ${vacuous} vacuous assertions by ${total} added ones, which is not a share of anything`);
  return vacuous >= VACUOUS_MIN && vacuous >= VACUOUS_SHARE * total;
}

function report({ findings, vacuous, total }) {
  assert(Array.isArray(findings), `report prints ${typeof findings} as the conditions that cannot fail, and its exit code counts the lines it refuses`);
  assert(vacuous <= total, `report is about to put ${vacuous} vacuous assertions over the ${total} that were added, so the percentage it prints would be past the whole diff`);
  for (const f of findings) {
    process.stdout.write(
      `${f.path}:${f.line}: the assertion condition \`${f.cond}\` is true whatever the code under test does` +
        ` — assert a value the function actually checks, or drop the assertion\n`,
    );
  }
  const refused = shareRefused(vacuous, total);
  if (refused) {
    const pct = total ? Math.round((vacuous / total) * 100) : 0;
    process.stdout.write(
      `padding: ${vacuous} of ${total} added assertions are vacuous (${pct}%), at or past the ${Math.round(VACUOUS_SHARE * 100)}%` +
        ` this gate refuses — "x !== undefined" and its equivalents do not say what the code must do\n`,
    );
  } else if (!findings.length) {
    process.stdout.write(
      `padding: judged ${total} added assertion${total === 1 ? "" : "s"}, ${vacuous} vacuous, none refused\n`,
    );
  }
  return findings.length || refused ? 1 : 0;
}

export function runPadding({ base, head = "HEAD" }) {
  assert(typeof base === "string" && base !== "", `runPadding diffs ${JSON.stringify(base)}...${head}, and an empty base compares the head against the working tree instead of the ref it was asked about`);
  assert(typeof head === "string" && head !== "", `runPadding diffs ${base}...${JSON.stringify(head)}, and an empty head compares against nothing at all`);
  const headSha = execFileSync("git", ["rev-parse", "--verify", `${head}^{commit}`], { encoding: "utf8" }).trim();
  assert(HEAD_SHA.test(headSha), `rev-parse verified ${head} as ${JSON.stringify(headSha)}; collect reads every added path's blob at ${headSha}:<path>, and a value that is not a sha reads a different object for each file`);
  const diff = execFileSync("git", pinnedDiffArgs(["diff", "-U0", "-M", `${base}...${headSha}`]), {
    encoding: "utf8",
    maxBuffer: DIFF_MAX_BUFFER,
  });
  return report(collect(addedLines(diff), headSha));
}
