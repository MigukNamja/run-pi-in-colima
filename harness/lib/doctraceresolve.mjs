import assert from "node:assert/strict";

const RESOLVE_STEP_LIMIT = 100000;

function newFrame(rhs) {
  assert(typeof rhs === "string", `newFrame was handed ${JSON.stringify(rhs)} as the right-hand side to resolve, and it scans that text for $VAR references — a non-string carries no substitutions and the frame resolves the rule to its own text`);
  const frame = { out: rhs, ms: [...rhs.matchAll(/\$([A-Z][A-Z0-9_]*)/g)], mi: 0, entries: null, ei: 0 };
  assert(frame.ms.every((m) => typeof m[1] === "string" && m[1].length > 0), `newFrame scanned ${JSON.stringify(rhs)} and found ${JSON.stringify(frame.ms.length)} $VAR references, and each name is what advanceFrame looks up in the rule map — a match with no name is looked up as undefined and resolves to nothing`);
  return frame;
}

function advanceFrame(f, map, stack) {
  assert(f !== null && typeof f === "object", `advanceFrame was handed ${JSON.stringify(f)} as the frame it walks, and every position it reads is a field of that value — anything else throws inside the walker instead of answering done, cycle or descend`);
  assert(typeof map?.get === "function", `advanceFrame was handed ${JSON.stringify(map)} as the rule map it looks names up in, and it calls get() on that value — anything else throws while the walker is deciding whether to descend`);
  if (f.entries === null) {
    if (f.mi >= f.ms.length) return "done";
    const name = f.ms[f.mi][1];
    if (stack.has(name)) return "cycle";
    f.entries = map.get(name) ?? null;
    f.ei = 0;
    if (f.entries === null) f.mi++;
    return "next";
  }
  if (f.ei >= f.entries.length) {
    f.entries = null;
    f.mi++;
    return "next";
  }
  return "descend";
}

export function resolveRhs(rhs, map, stack) {
  assert(typeof rhs === "string", `resolveRhs was asked to resolve ${JSON.stringify(rhs)}, and the answer is the text with every $VAR reference substituted — a non-string resolves to itself and the caller reports a rule that was never expanded`);
  assert(typeof map?.get === "function", `resolveRhs was given ${JSON.stringify(map)} as the map of rule names to their right-hand sides, and every descent looks a name up in it — anything else throws inside the walker rather than answering that the name is unknown`);
  const frames = [newFrame(rhs)];
  for (let steps = RESOLVE_STEP_LIMIT; steps > 0; steps--) {
    const f = frames[frames.length - 1];
    const act = advanceFrame(f, map, stack);
    if (act === "cycle") return null;
    if (act === "descend") {
      stack.add(f.ms[f.mi][1]);
      frames.push(newFrame(f.entries[f.ei].rhs));
    } else if (act === "done") {
      frames.pop();
      if (frames.length === 0) return f.out;
      const parent = frames[frames.length - 1];
      stack.delete(parent.ms[parent.mi][1]);
      if (f.out === null) return null;
      parent.out = parent.out.split(parent.ms[parent.mi][0]).join(f.out);
      parent.ei++;
    }
  }
  return null;
}
