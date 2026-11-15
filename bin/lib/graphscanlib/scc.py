"""Cycle detection: Tarjan SCC over the module graph."""

import sys


def tarjan_scc(adj):
    """Tarjan SCC over an adjacency dict; only SCCs with more than one node
    are cycles (self-edges are already excluded at edge construction).
    Deterministic order."""
    index, low, onstack, stack, sccs = {}, {}, set(), [], []
    counter = [0]

    def strongconnect(v):
        index[v] = low[v] = counter[0]
        counter[0] += 1
        stack.append(v)
        onstack.add(v)
        for w in sorted(adj.get(v, ())):
            if w not in index:
                strongconnect(w)
                low[v] = min(low[v], low[w])
            elif w in onstack:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            scc = pop_scc(stack, onstack, v)
            if len(scc) > 1:
                sccs.append(sorted(scc))

    sys.setrecursionlimit(max(10000, len(adj) * 10))
    for v in sorted(adj):
        if v not in index:
            strongconnect(v)
    return sorted(sccs)


def pop_scc(stack, onstack, v):
    scc = []
    while True:
        w = stack.pop()
        onstack.discard(w)
        scc.append(w)
        if w == v:
            break
    return scc


def find_cycles(edges):
    adj = {}
    for a, b in edges:
        adj.setdefault(a, set()).add(b)
    return sorted(tarjan_scc(adj))
