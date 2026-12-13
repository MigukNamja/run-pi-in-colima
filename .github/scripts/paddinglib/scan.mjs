import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { maskJs } from "../assertionslib/mask.mjs";
import { findAssertions } from "./calls.mjs";
import { collectBindings } from "./bindings.mjs";
import { classifyCondition } from "./rules.mjs";

const CODE = /\.(mjs|cjs|js)$/;
const VACUOUS_MIN = 3;
const VACUOUS_SHARE = 0.5;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const DIFF_MAX_BUFFER = 256 * 1024 * 1024;

function trackHunk(out, raw, state) {
  if (raw.startsWith("+++ b/")) {
    state.file = raw.slice(6);
    out.set(state.file, new Set());
    return;
  }
  if (!state.file) return;
  const h = HUNK.exec(raw);
  if (h) {
    state.line = Number(h[1]);
    return;
  }
  const set = out.get(state.file);
  if (!set) return;
  if (raw.startsWith("+")) {
    set.add(state.line);
    state.line += 1;
  }
}

export function addedLines(diffText) {
  const out = new Map();
  const state = { file: null, line: 0 };
  for (const raw of diffText.split("\n")) trackHunk(out, raw, state);
  return out;
}

function inScope(path, src, lines) {
  if (!CODE.test(path) || !lines.size) return [];
  let masked;
  try {
    masked = maskJs(src);
  } catch {
    return [];
  }
  const found = findAssertions(masked);
  return found.filter((a) => lines.has(a.line));
}

function judge(src, calls, bindings) {
  const out = [];
  for (const call of calls) {
    const cond = src.slice(call.from, call.to).trim();
    const verdict = classifyCondition(cond, bindings);
    out.push({ line: call.line, cond, verdict });
  }
  return out;
}

function collect(added) {
  const findings = [];
  let total = 0;
  let vacuous = 0;
  for (const [path, lines] of added) {
    let src;
    try {
      src = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const calls = inScope(path, src, lines);
    if (!calls.length) continue;
    const verdicts = judge(src, calls, collectBindings(src));
    for (const v of verdicts) {
      total += 1;
      if (v.verdict === "vacuous") vacuous += 1;
      if (v.verdict === "static") findings.push({ path, line: v.line, cond: v.cond });
    }
  }
  return { findings, total, vacuous };
}

function shareRefused(vacuous, total) {
  return vacuous >= VACUOUS_MIN && vacuous >= VACUOUS_SHARE * total;
}

function report({ findings, vacuous, total }) {
  for (const f of findings) {
    process.stdout.write(
      `${f.path}:${f.line}: the assertion condition \`${f.cond}\` is true whatever the code under test does` +
        ` — assert a value the function actually checks, or drop the assertion\n`,
    );
  }
  if (shareRefused(vacuous, total)) {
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
  return findings.length || shareRefused(vacuous, total) ? 1 : 0;
}

export function runPadding({ base, head = "HEAD" }) {
  const diff = execFileSync("git", ["diff", "-U0", "--no-color", "-M", `${base}..${head}`], {
    encoding: "utf8",
    maxBuffer: DIFF_MAX_BUFFER,
  });
  return report(collect(addedLines(diff)));
}
