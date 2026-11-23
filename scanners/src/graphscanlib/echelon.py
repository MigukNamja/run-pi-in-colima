"""The echelon rules over one scan: manifest coverage, new-module range,
upward edges against the shrink-only baseline, the fan-out ceiling."""

import json

from .lex import die

MANIFEST = ".complexity-echelons.json"
BASELINE = ".complexity-baseline.json"
CE_CEILING = 24


def load_manifest(root):
    path = root / MANIFEST
    if not path.is_file():
        die(f"{MANIFEST} is missing — the echelon manifest is one entry per module")
    return json.loads(path.read_text())["echelons"]


def load_upward(root):
    return {tuple(e) for e in json.loads((root / BASELINE).read_text())["rules"]["A4_upward_edges"]}


def upward_edges(scan, ech):
    return [tuple(e) for e in scan["edges"] if e[0] in ech and e[1] in ech and ech[e[1]] > ech[e[0]]]


def coverage_findings(scan, ech):
    out, bad = [], set()
    for name in scan["modules"]:
        if name not in ech:
            bad.add(name)
            out.append(f"no echelon: {name} has no entry in {MANIFEST} — add \"{name}\": <echelon> between its deepest dependency and its shallowest dependent")
    for name in ech:
        if name not in scan["modules"]:
            out.append(f"orphan echelon: {MANIFEST} has an entry for {name}, which matches no module — delete that line")
    return out, bad


def suggest(lo, hi):
    if hi is None:
        return lo if lo is not None else 0
    return (lo + hi) // 2 if lo is not None else hi


def dependency_range(scan, ech, name):
    deps = [ech[d] for d in scan["modules"][name]["depends_on"] if d in ech]
    users = [ech[m] for m, v in scan["modules"].items() if name in v["depends_on"] and m in ech]
    return (max(deps) if deps else None), (min(users) if users else None)


def out_of_range(value, lo, hi):
    return (lo is not None and value < lo) or (hi is not None and value > hi)


def range_message(name, value, lo, hi):
    empty = "" if lo is None or hi is None or lo <= hi else "; the range is empty, so no value fits: escalate now"
    return (
        f"echelon range: new module {name} has echelon {value}, outside {'-inf' if lo is None else lo}..{'+inf' if hi is None else hi} "
        f"(at least its deepest dependency, at most its shallowest dependent) — set it to {suggest(lo, hi)}" + empty
    )


def range_findings(scan, ech, base_names, renamed):
    out, bad = [], set()
    for name in sorted(n for n in scan["modules"] if n in ech and n not in base_names and n not in renamed):
        lo, hi = dependency_range(scan, ech, name)
        if out_of_range(ech[name], lo, hi):
            bad.add(name)
            out.append(range_message(name, ech[name], lo, hi))
    return out, bad


def edge_findings(scan, ech, allowed, bad):
    out = []
    current = upward_edges(scan, ech)
    for a, b in current:
        if (a, b) in allowed or a in bad or b in bad:
            continue
        out.append(
            f"upward edge: {a} (echelon {ech[a]}) → {b} (echelon {ech[b]}) is not in the baseline. Fix in-session: drop the edge, "
            f"or route it through a module at echelon {ech[a]} or lower. If neither is possible without reordering existing modules — no in-session fix: escalate now"
        )
    live = set(current)
    for a, b in sorted(allowed):
        if (a, b) not in live:
            out.append(f"stale baseline: delete the line [\"{a}\", \"{b}\"] from A4_upward_edges in {BASELINE} — that edge is gone or no longer upward")
    return out


def ceiling_findings(scan):
    return [
        f"fan-out ceiling: {n} depends on {m['ce']} modules, over the ceiling of {CE_CEILING}. Fix one of: remove a dependency, "
        "reuse a facade the module already depends on, or split the module"
        for n, m in scan["modules"].items()
        if m["ce"] > CE_CEILING
    ]
