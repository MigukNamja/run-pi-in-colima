"""Cycle detection: Tarjan SCC over the module graph."""


def tarjan_scc(adj):
    """Tarjan SCC over an adjacency dict; only SCCs with more than one node
    are cycles (self-edges are already excluded at edge construction).
    Deterministic order."""
    assert isinstance(adj, dict), f"tarjan_scc needs an adjacency dict, got adj={adj!r}"
    state = {"index": {}, "low": {}, "onstack": set(), "stack": [], "sccs": []}
    for v in sorted(adj):
        if v not in state["index"]:
            visit(adj, state, v)
    result = sorted(state["sccs"])
    assert len(result) <= len(adj), f"tarjan_scc found more SCCs than nodes: result={result!r}, adj={adj!r}"
    return result


def enter(adj, state, work):
    assert work, f"enter needs a work stack seeded with (node, None), got work={work!r}"
    v = work[-1][0]
    index = state["index"]
    assert v not in index, f"enter needs an unvisited node, got v={v!r}, index={index!r}"
    index[v] = state["low"][v] = len(index)
    state["stack"].append(v)
    state["onstack"].add(v)
    work[-1] = (v, iter(sorted(adj.get(v, ()))))
    assert v in state["onstack"], f"enter must leave v on the stack, got v={v!r}, state={state!r}"


def advance(adj, state, work):
    assert work, f"advance needs a non-empty work stack, got work={work!r}"
    v, children = work[-1]
    index, low = state["index"], state["low"]
    for w in children:
        if w not in index:
            work.append((w, None))
            enter(adj, state, work)
            return
        if w in state["onstack"]:
            low[v] = min(low[v], index[w])
    work.pop()
    close(state, work, v)
    assert not work or work[-1][0] != v, f"advance must pop v, got v={v!r}, work={work!r}"


def close(state, work, v):
    assert v in state["index"], f"close needs an indexed node, got v={v!r}, state={state!r}"
    low = state["low"]
    if work:
        parent = work[-1][0]
        low[parent] = min(low[parent], low[v])
    if low[v] == state["index"][v]:
        scc = pop_scc(state["stack"], state["onstack"], v)
        if len(scc) > 1:
            state["sccs"].append(sorted(scc))
    assert low[v] <= state["index"][v], f"close needs low <= index, got v={v!r}, state={state!r}"


def visit(adj, state, root):
    assert root in adj, f"visit needs a root that is a key of adj, got root={root!r}, adj={adj!r}"
    work = [(root, None)]
    enter(adj, state, work)
    for _ in range(2 * (len(adj) + sum(len(n) for n in adj.values())) + 2):
        if not work:
            break
        advance(adj, state, work)
    assert not work, f"visit ran out of steps, got work={work!r}, root={root!r}"


def pop_scc(stack, onstack, v):
    assert v in stack, f"pop_scc needs v on the stack, got v={v!r}, stack={stack!r}"
    scc = []
    for _ in range(len(stack)):
        w = stack.pop()
        onstack.discard(w)
        scc.append(w)
        if w == v:
            break
    assert scc and scc[-1] == v, f"pop_scc must end at v, got scc={scc!r}, v={v!r}"
    return scc


def find_cycles(edges):
    assert edges is not None, f"find_cycles needs an iterable of (a, b) edges, got edges={edges!r}"
    adj = {}
    for a, b in edges:
        adj.setdefault(a, set()).add(b)
    cycles = sorted(tarjan_scc(adj))
    assert all(len(c) > 1 for c in cycles), f"find_cycles must return only multi-node SCCs, got cycles={cycles!r}"
    return cycles
