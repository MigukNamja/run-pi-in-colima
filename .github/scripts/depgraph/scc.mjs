import assert from "node:assert";

function adjacency(edges) {
  assert(Array.isArray(edges), `edges must be an array, got ${typeof edges}`);
  const adj = new Map();
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
  }
  assert(adj instanceof Map, `adjacency must return a Map, got ${typeof adj}`);
  return adj;
}

function popComponent(state, v) {
  assert(state.onStack.has(v), `${v} must be on the stack to close its component`);
  assert(state.stack.includes(v), `${v} must be in the stack array, size ${state.stack.length}`);
  const comp = [];
  let w;
  do {
    w = state.stack.pop();
    state.onStack.delete(w);
    comp.push(w);
  } while (w !== v);
  state.out.push(comp);
}

function enter(state, v) {
  assert(state.adj.has(v), `${v} must be a node of the graph`);
  assert(!state.index.has(v), `${v} must not be visited twice`);
  state.index.set(v, state.index.size);
  state.low.set(v, state.index.get(v));
  state.stack.push(v);
  state.onStack.add(v);
  state.work.push({ v, i: 0 });
}

function advance(state) {
  const { index, low, onStack, adj, work } = state;
  assert(work.length > 0, `advance needs a frame, work has ${work.length}`);
  const frame = work[work.length - 1];
  assert(adj.has(frame.v), `${frame.v} must be a node of the graph`);
  const next = adj.get(frame.v)[frame.i];
  if (frame.i >= adj.get(frame.v).length) {
    if (low.get(frame.v) === index.get(frame.v)) popComponent(state, frame.v);
    work.pop();
    return;
  }
  if (!index.has(next)) return enter(state, next);
  frame.i += 1;
  if (onStack.has(next)) low.set(frame.v, Math.min(low.get(frame.v), low.get(next)));
}

function visit(state, root, limit) {
  assert(state.adj.has(root), `${root} must be a node of the graph`);
  assert(limit > 0, `limit must be positive, got ${limit}`);
  enter(state, root);
  for (let n = 0; n < limit && state.work.length > 0; n++) advance(state);
  assert(state.work.length === 0, `visit of ${root} must finish within ${limit} steps`);
}

export function components(edges) {
  assert(Array.isArray(edges), `edges must be an array, got ${typeof edges}`);
  const adj = adjacency(edges);
  const state = { adj, index: new Map(), low: new Map(), onStack: new Set(), stack: [], work: [], out: [] };
  let limit = 1;
  for (const targets of adj.values()) limit += 2 + targets.length;
  for (const v of adj.keys()) if (!state.index.has(v)) visit(state, v, limit);
  assert(state.index.size === adj.size, `visited ${state.index.size} of ${adj.size} nodes`);
  return state.out;
}

export function cyclicEdges(edges) {
  assert(Array.isArray(edges), `edges must be an array, got ${typeof edges}`);
  const owner = new Map();
  components(edges).forEach((comp, id) => comp.forEach((v) => owner.set(v, id)));
  const unique = new Map();
  for (const [a, b] of edges) {
    if (owner.get(a) === owner.get(b)) unique.set(`${a}\0${b}`, [a, b]);
  }
  const sorted = [...unique.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, e]) => e);
  assert(sorted.length <= edges.length, `${sorted.length} cyclic edges exceed ${edges.length} edges`);
  return sorted;
}
