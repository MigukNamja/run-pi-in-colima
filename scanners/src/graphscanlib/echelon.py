"""The echelon rules over one scan: manifest coverage, new-module range,
upward edges against the shrink-only baseline, the fan-out ceiling."""

import json

from .lex import raise_graph_fault

MANIFEST = ".complexity-echelons.json"
BASELINE = ".complexity-baseline.json"
CE_CEILING = 24


def load_manifest(root):
    path = root / MANIFEST
    if not path.is_file():
        raise_graph_fault(f"{MANIFEST} is missing — the echelon manifest is one entry per module")
    ech = json.loads(path.read_text())["echelons"]
    assert isinstance(ech, dict), f"{MANIFEST} under {root} maps every module to its echelon and read as {type(ech).__name__} — the range and order rules index it by module name, and anything else here compares module names against characters"
    assert all(isinstance(value, int) for value in ech.values()), f"{MANIFEST} under {root} records every echelon as a whole number, and {[(name, value) for name, value in ech.items() if not isinstance(value, int)]} is not — a text or float echelon would order a module above or below the wrong neighbour"
    return ech


def load_upward(root):
    entries = json.loads((root / BASELINE).read_text())["rules"]["A4_upward_edges"]
    assert isinstance(entries, list), f"{BASELINE} under {root} lists its upward edges as a list of pairs and {BASELINE} read {type(entries).__name__} — iterating a non-list yields no edge, and every upward edge in the baseline would read as gone"
    up = {tuple(e) for e in entries}
    assert all(len(edge) == 2 for edge in up), f"an upward edge is a from/to pair, and {[edge for edge in up if len(edge) != 2]} in {BASELINE} is not — a one-name entry would be an edge from a module to itself, which the scan never reports"
    return up


def upward_edges(scan, ech):
    assert isinstance(scan["edges"], list), f"upward_edges reads the graph's edges out of the scan and got {type(scan['edges']).__name__} — with anything else here the baseline records no upward edge and the shrink-only rule starts from nothing"
    out = [tuple(e) for e in scan["edges"] if e[0] in ech and e[1] in ech and ech[e[1]] > ech[e[0]]]
    assert all(ech[b] > ech[a] for a, b in out), f"every upward edge runs to a module at a higher echelon number than its source, and {[edge for edge in out if not ech[edge[1]] > ech[edge[0]]]} does not — an edge that is level or downward baselined here would be allowed to stay forever"
    return out


def coverage_findings(scan, ech):
    assert isinstance(ech, dict), f"coverage judges the scan's modules against the manifest and got {type(ech).__name__} where {MANIFEST}'s entries live — every module would read as un-echeloned and the gate would refuse the whole graph"
    out, bad = [], set()
    for name in scan["modules"]:
        if name not in ech:
            bad.add(name)
            out.append(f"no echelon: {name} has no entry in {MANIFEST} — add \"{name}\": <echelon> between its deepest dependency and its shallowest dependent")
    for name in ech:
        if name not in scan["modules"]:
            out.append(f"orphan echelon: {MANIFEST} has an entry for {name}, which matches no module — delete that line")
    assert all(name not in ech for name in bad), f"the modules coverage marked bad are the ones {MANIFEST} carries no entry for, and {[name for name in bad if name in ech]} has one — a bad module the range rule then judges would be reported twice for one fault"
    return out, bad


def suggest(lo, hi):
    assert lo is None or isinstance(lo, int), f"suggest halves the range between a module's deepest dependency and its shallowest dependent, and the floor came in as {lo!r} of type {type(lo).__name__} — a text floor would compare against a number and register the module at an echelon nothing brackets"
    assert hi is None or isinstance(hi, int), f"suggest halves the range between a module's deepest dependency and its shallowest dependent, and the ceiling came in as {hi!r} of type {type(hi).__name__} — a text ceiling would be averaged with a number and register the module at an echelon nothing brackets"
    if hi is None:
        return lo if lo is not None else 0
    return (lo + hi) // 2 if lo is not None else hi


def dependency_range(scan, ech, name):
    assert name in scan["modules"], f"dependency_range reads {name!r}'s dependencies out of the scan of this graph, and {name!r} is not one of the {len(scan['modules'])} modules in it — the range would come back as a KeyError from the lookup instead of naming the module the manifest is missing"
    deps = [ech[d] for d in scan["modules"][name]["depends_on"] if d in ech]
    users = [ech[m] for m, v in scan["modules"].items() if name in v["depends_on"] and m in ech]
    lo = max(deps) if deps else None
    hi = min(users) if users else None
    assert len(deps) <= len(scan["modules"][name]["depends_on"]), f"the floor of {name}'s range is the deepest echelon among its {len(scan['modules'][name]['depends_on'])} dependencies, and {len(deps)} of them are registered in the manifest — a dependency counted twice would lift the floor above the deepest module {name} really depends on"
    return lo, hi


def out_of_range(value, lo, hi):
    assert isinstance(value, int), f"the range test judges a module's echelon against its bracket and got {value!r} of type {type(value).__name__} — a text echelon would compare against the bracket's numbers and be called out of range for every module"
    verdict = (lo is not None and value < lo) or (hi is not None and value > hi)
    assert isinstance(verdict, bool), f"the range test answers yes or no for the echelon {value} between {lo!r} and {hi!r} and returned {verdict!r} of type {type(verdict).__name__} — a truthy non-bool refuses a module that sits inside its bracket, a falsy one lets it through"
    return verdict


def range_message(name, value, lo, hi):
    assert isinstance(value, int), f"the range message reports the echelon a new module sits outside at, and {name!r} came in at {value!r} of type {type(value).__name__} — the operator would be told to move a value that is not a number"
    empty = "" if lo is None or hi is None or lo <= hi else "; the range is empty, so no value fits: escalate now"
    message = (
        f"echelon range: new module {name} has echelon {value}, outside {'-inf' if lo is None else lo}..{'+inf' if hi is None else hi} "
        f"(at least its deepest dependency, at most its shallowest dependent) — set it to {suggest(lo, hi)}" + empty
    )
    assert name in message and str(value) in message, f"a range message names the module and the echelon the operator must move, and for {name!r} it read {message!r} — a finding that omits either cannot be acted on"
    return message


def range_findings(scan, ech, base_names, renamed):
    assert isinstance(renamed, dict), f"range judges only the modules this diff did not carry over, looked up through the renames git reported, and got {type(renamed).__name__} — a non-mapping rename table reads a moved module as new and judges its range against a bracket it never had"
    out, bad = [], set()
    for name in sorted(n for n in scan["modules"] if n in ech and n not in base_names and n not in renamed):
        lo, hi = dependency_range(scan, ech, name)
        if out_of_range(ech[name], lo, hi):
            bad.add(name)
            out.append(range_message(name, ech[name], lo, hi))
    assert all(line.startswith("echelon range:") for line in out), f"every finding range finds carries its own rule label, and {[line for line in out if not line.startswith('echelon range:')]} does not — the gate prints the tamper rule's findings beside these, and an unlabelled line reads as the other rule's"
    return out, bad


def edge_findings(scan, ech, allowed, bad):
    assert isinstance(allowed, set), f"the upward-edge rule compares the graph's edges against the baseline's, a set of pairs, and got {type(allowed).__name__} — iterating anything else leaves every edge unbaselined and the gate refuses the whole graph"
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
    assert all(line.startswith(("upward edge:", "stale baseline:")) for line in out), f"every finding edge finds carries its own rule label, and {[line for line in out if not line.startswith(('upward edge:', 'stale baseline:'))]} does not — the gate prints the other rules' findings beside these, and an unlabelled line reads as theirs"
    return out


def ceiling_findings(scan):
    assert isinstance(scan["modules"], dict), f"the fan-out ceiling is judged per module of the scan and got {type(scan['modules']).__name__} where the modules live — with anything else here no module is judged and the ceiling never fires"
    out = [
        f"fan-out ceiling: {n} depends on {m['ce']} modules, over the ceiling of {CE_CEILING}. Fix one of: remove a dependency, "
        "reuse a facade the module already depends on, or split the module"
        for n, m in scan["modules"].items()
        if m["ce"] > CE_CEILING
    ]
    assert all(line.startswith("fan-out ceiling:") for line in out), f"every finding the ceiling pass reports carries its own rule label, and {[line for line in out if not line.startswith('fan-out ceiling:')]} does not — the gate prints the other rules' findings beside these, and an unlabelled line reads as theirs"
    return out
