"""Edge construction (call edges + source edges) and the module metrics."""

import posixpath
import re

from .lex import SOURCE_RE
from .resolve import assignment_dirs, resolve_source


def call_edges(name, text, owners):
    assert isinstance(name, str) and isinstance(text, str), f"call_edges searches one module's text for another module's functions and got the module {name!r} with text of type {type(text).__name__} — a search over text that is not text raises inside the regex instead of reporting no calls"
    out = set()
    for fn, (owner, _p, _l) in owners.items():
        if owner == name or not re.search(rf"\b{re.escape(fn)}\b", text):
            continue
        out.add((name, owner))
    assert all(edge[0] == name for edge in out), f"every call edge carries {name!r} as its source, and {[edge for edge in out if edge[0] != name]} does not — an edge filed under another module moves that module's fan-out and instability onto {name}"
    return out


def source_edges(name, path, stripped, rel_to_module):
    assert all(isinstance(line, str) for _, line in stripped), f"source_edges matches 'source' lines in the stripped lines of one module and got a line of type {next((type(line).__name__ for _, line in stripped if not isinstance(line, str)), 'ok')} — the match runs against every line, so one that is not text stops the scan instead of contributing no edge"
    assert isinstance(path, str), f"source_edges proves a relative token against the directory of the module that writes it and got {path!r} of type {type(path).__name__} — without the path no assignment is anchored and every $VAR token stays unexpanded"
    out = set()
    var_dirs = assignment_dirs(posixpath.dirname(path), stripped)
    for lineno, line in stripped:
        m = SOURCE_RE.match(line)
        if not m:
            continue
        target = resolve_source(m.group(1), rel_to_module, var_dirs, lineno)
        if not target or target == name:
            continue
        out.add((name, target))
    assert all(target in set(rel_to_module.values()) for _, target in out), f"every edge source_edges reports runs to a module the walk found, and {[target for _, target in out if target not in set(rel_to_module.values())]} is not one of the {len(rel_to_module)} modules — the gate would count fan-out to a module it never read"
    return out


def scan_edges(modules, owners, rel_to_module):
    assert isinstance(modules, dict), f"scan_edges walks the modules of one scan and got {type(modules).__name__} where the {len(modules)} scanned modules live — with anything else here no module is walked and the graph comes back empty"
    edges = set()
    for name, meta in modules.items():
        text = "\n".join(line for _, line in meta["stripped"])
        edges.update(call_edges(name, text, owners))
        edges.update(source_edges(name, meta["path"], meta["stripped"], rel_to_module))
    found = sorted(edges)
    known = set(modules)
    assert all(a in known and b in known for a, b in found), f"every edge scan_edges returns runs between two modules of the scan, and {[edge for edge in found if edge[0] not in known or edge[1] not in known]} does not — the rules would judge fan-out to and from a module that was never read"
    return found


def scan_metrics(modules, edges):
    assert isinstance(modules, dict), f"scan_metrics writes one row per scanned module and got {type(modules).__name__} where the modules live — with anything else here the counts land on no module and every rule reads a graph with no rows"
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
    assert sum(ce.values()) == len(edges) == sum(ca.values()), f"the fan-out and fan-in scan_metrics counts per module add up to the {len(edges)} edges it was handed, and they came out {sum(ce.values())} and {sum(ca.values())} — an edge counted in the wrong column moves its module's instability onto the wrong side of the ratio"
