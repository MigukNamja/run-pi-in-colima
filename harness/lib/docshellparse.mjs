import assert from "node:assert/strict";

function caseArmFlags(arm) {
  assert(typeof arm === "string", `caseArmFlags read the arms of the argument-parse case block out of ${JSON.stringify(arm)}, and it cuts that text at the first closing paren — anything else throws before a single accepted flag is read`);
  const patEnd = arm.indexOf(")");
  if (patEnd < 0) return null;
  const flags = [];
  for (const raw of arm.slice(0, patEnd).split("|")) {
    const flag = raw.trim();
    if (/^--?[A-Za-z][\w-]*$/.test(flag)) flags.push(flag);
  }
  const hit = { flags, removed: /was removed/.test(arm) };
  assert(hit.flags.every((f) => f.startsWith("-")), `caseArmFlags read ${JSON.stringify(hit.flags.length)} flag(s) out of the arm ending at ${JSON.stringify(patEnd)}, and the grounding matches a flag mentioned in the docs against them — an entry without its dashes never matches and a documented flag reads as unknown`);
  return hit;
}

function mergeCaseFlagSets(armsSrc) {
  assert(typeof armsSrc === "string", `mergeCaseFlagSets read ${JSON.stringify(armsSrc?.length)} characters of case block for the accepted and removed flag sets, and it splits that text on the arm separator — anything else throws before either set is filled`);
  const accepted = new Set();
  const removed = new Set();
  for (const arm of armsSrc.split(";;")) {
    const parsed = caseArmFlags(arm);
    if (!parsed) continue;
    const into = parsed.removed ? removed : accepted;
    for (const flag of parsed.flags) into.add(flag);
  }
  const all = [...accepted, ...removed];
  assert(all.every((f) => typeof f === "string"), `mergeCaseFlagSets collected ${JSON.stringify(accepted.size)} accepted and ${JSON.stringify(removed.size)} removed flag(s), and each one is compared against a flag the documentation mentions — an entry that is not text never compares equal and a documented flag reads as unknown`);
  return { accepted, removed };
}

function assignmentsIn(src) {
  assert(typeof src === "string", `assignmentsIn read ${JSON.stringify(src?.length)} characters of shell source for the variables it grounds, and it scans each line of that text for an assignment — anything else throws before a single value is read`);
  const out = [];
  for (const line of src.split("\n")) {
    for (const m of line.matchAll(/(?:^|[;\s])([A-Z][A-Z0-9_]*)=("[^"]*"|'[^']*'|[^;\s]+)/g)) {
      if (m[1] === "HOME") continue;
      out.push({ name: m[1], rhs: m[2].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1") });
    }
  }
  assert(out.every((a) => a.name !== "HOME"), `assignmentsIn collected ${JSON.stringify(out.length)} assignment(s) out of ${JSON.stringify(src.length)} characters, and HOME is the one variable the grounding must not resolve — a HOME assignment in the map turns every ~/ path into a repo path the tree is asked to hold`);
  return out;
}

export function buildVarMap(sources) {
  assert(Array.isArray(sources), `buildVarMap collected ${JSON.stringify(sources?.length)} source(s) of shell assignments, and it walks that list file by file — anything else throws before a single value is grounded`);
  const map = new Map();
  const put = (file, name, rhs) => {
    assert(name?.length > 0, `buildVarMap filed ${JSON.stringify(rhs)} under the name ${JSON.stringify(name)} read out of ${JSON.stringify(file)}, and the resolver looks a variable up by that name — an empty key answers for every name the trace has not assigned`);
    assert(typeof rhs === "string", `buildVarMap filed ${JSON.stringify(rhs)} as the value of ${JSON.stringify(name)} read out of ${JSON.stringify(file)}, and the resolver scans that value for further variables — anything else throws inside the resolver rather than reporting an ungrounded variable`);
    if (!map.has(name)) map.set(name, []);
    map.get(name).push({ file, rhs });
  };
  for (const { file, src } of sources) {
    for (const a of assignmentsIn(src)) put(file, a.name, a.rhs);
  }
  assert([...map.values()].every((list) => list.every((e) => typeof e.rhs === "string")), `buildVarMap grounded ${JSON.stringify(map.size)} variable name(s) across ${JSON.stringify(sources.length)} source(s), and the resolver walks each value looking for the variables it names — a value that is not text throws inside the resolver instead of reporting the variable as ungrounded`);
  return map;
}

export { mergeCaseFlagSets };
