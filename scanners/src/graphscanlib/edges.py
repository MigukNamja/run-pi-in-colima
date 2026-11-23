"""Edge construction (call edges + source edges) and the module metrics."""

import re

from .lex import SOURCE_RE
from .resolve import resolve_source


def call_edges(name, text, owners):
    out = set()
    for fn, (owner, _p, _l) in owners.items():
        if owner == name or not re.search(rf"\b{re.escape(fn)}\b", text):
            continue
        out.add((name, owner))
    return out


def source_edges(name, stripped, rel_to_module):
    out = set()
    for _, line in stripped:
        m = SOURCE_RE.match(line)
        if not m:
            continue
        target = resolve_source(m.group(1), rel_to_module)
        if not target or target == name:
            continue
        out.add((name, target))
    return out


def scan_edges(modules, owners, rel_to_module):
    edges = set()
    for name, meta in modules.items():
        text = "\n".join(line for _, line in meta["stripped"])
        edges.update(call_edges(name, text, owners))
        edges.update(source_edges(name, meta["stripped"], rel_to_module))
    return sorted(edges)


def scan_metrics(modules, edges):
    ca, ce = {}, {}
    for a, b in edges:
        ce[a] = ce.get(a, 0) + 1
        ca[b] = ca.get(b, 0) + 1
    for name, meta in modules.items():
        c, e = ca.get(name, 0), ce.get(name, 0)
        if meta["function_names"]:
            depth = {"loc_per_fn": meta["loc"] / len(meta["function_names"])}
        else:
            depth = {"loc": meta["loc"]}
        meta.update(
            {
                "functions": len(meta["function_names"]),
                "depth": depth,
                "ca": c,
                "ce": e,
                "instability": (e / (c + e)) if (c + e) else 0.0,
                "depends_on": sorted({b for a, b in edges if a == name}),
            }
        )
        for key in ("stripped",):
            del meta[key]
