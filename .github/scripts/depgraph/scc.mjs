function adjacency(edges) {
  const adj = new Map();
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
  }
  return adj;
}

function popComponent(state, v) {
  const comp = [];
  let w;
  do {
    w = state.stack.pop();
    state.onStack.delete(w);
    comp.push(w);
  } while (w !== v);
  state.out.push(comp);
}

function visit(state, v) {
  const { index, low, onStack, stack, adj } = state;
  index.set(v, index.size);
  low.set(v, index.get(v));
  stack.push(v);
  onStack.add(v);
  for (const w of adj.get(v)) {
    if (!index.has(w)) visit(state, w);
    if (onStack.has(w)) low.set(v, Math.min(low.get(v), low.get(w)));
  }
  if (low.get(v) === index.get(v)) popComponent(state, v);
}

export function components(edges) {
  const adj = adjacency(edges);
  const state = { adj, index: new Map(), low: new Map(), onStack: new Set(), stack: [], out: [] };
  for (const v of adj.keys()) if (!state.index.has(v)) visit(state, v);
  return state.out;
}

export function cyclicEdges(edges) {
  const owner = new Map();
  components(edges).forEach((comp, id) => comp.forEach((v) => owner.set(v, id)));
  const unique = new Map();
  for (const [a, b] of edges) {
    if (owner.get(a) === owner.get(b)) unique.set(`${a}\0${b}`, [a, b]);
  }
  return [...unique.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, e]) => e);
}
