const RESOLVE_STEP_LIMIT = 100000;

function newFrame(rhs) {
  return { out: rhs, ms: [...rhs.matchAll(/\$([A-Z][A-Z0-9_]*)/g)], mi: 0, entries: null, ei: 0 };
}

function advanceFrame(f, map, stack) {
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
