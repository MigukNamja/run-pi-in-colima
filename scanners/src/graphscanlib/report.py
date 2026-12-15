"""Output shaping: the A3 budgets, the upward-edge baseline, the human table, the
churn summary."""

import json
import math

from .churn import collect_churn
from .echelon import load_manifest, upward_edges
from .lex import raise_graph_fault


def build_baseline(root, scan_result):
    assert isinstance(scan_result["modules"], dict), f"the baseline records one A3 budget per scanned module and got {type(scan_result['modules']).__name__} where the modules live — a baseline written from anything else here budgets no module and the depth rule is unenforced"
    if scan_result["cycles"]:
        raise_graph_fault(
            "refusing to rebaseline: the graph has cycles "
            f"({'; '.join(' → '.join(s) for s in scan_result['cycles'])}) — "
            "A1 is zero-tolerance and unbaselined; break the cycle first"
        )
    a3 = {}
    for name, m in scan_result["modules"].items():
        depth = m["depth"]
        if "loc_per_fn" in depth:
            a3[name] = {"loc_per_fn": math.ceil(depth["loc_per_fn"])}
        else:
            a3[name] = {"loc": depth["loc"]}
    baseline = {
        "rules": {
            "A1_cycles": scan_result["cycles"],
            "A3_depth": a3,
            "A4_upward_edges": upward_edges(scan_result, load_manifest(root)),
        }
    }
    assert not baseline["rules"]["A1_cycles"], f"the baseline refuses to record a graph with cycles, and it is being written from a scan of {len(scan_result['modules'])} modules that carries {[cycle for cycle in scan_result['cycles']]} — a recorded cycle would be baselined instead of refused"
    assert set(a3) == set(scan_result["modules"]), f"every module of the scan gets one A3 budget, and {[name for name in sorted(set(scan_result['modules']) ^ set(a3))]} has none — a module without a budget is exempt from the depth rule forever"
    return baseline


def print_sdp(scan_result):
    assert isinstance(scan_result["edges"], list), f"the report lists the edges that point at a more unstable module, read out of the scan's edges, and got {type(scan_result['edges']).__name__} — with anything else here the SDP line counts none of the graph's edges"
    mods = scan_result["modules"]
    sdp = [(a, b) for a, b in scan_result["edges"] if mods[a]["instability"] < mods[b]["instability"]]
    assert all(mods[a]["instability"] < mods[b]["instability"] for a, b in sdp), f"an SDP edge points at a module with strictly higher instability than its source, and {[edge for edge in sdp if not mods[edge[0]]['instability'] < mods[edge[1]]['instability']]} does not — an edge that does not qualify would be reported as one that violates the stable-dependencies principle"
    print(f"SDP (report only, never gated): {len(sdp)} edge(s) to a module with higher instability")
    for a, b in sdp:
        print(f"  {a} (I={mods[a]['instability']:.2f}) → {b} (I={mods[b]['instability']:.2f})")


def print_table(scan_result):
    mods = scan_result["modules"]
    assert isinstance(mods, dict), f"the table prints one row per scanned module and got {type(mods).__name__} where the modules live — with anything else here the summary counts a graph of no rows"
    assert all(isinstance(m["ce"], int) for m in mods.values()), f"the table prints one fan-out count per module in a whole-number column, and {[name for name, m in mods.items() if not isinstance(m['ce'], int)]} carries a count that is not one — a ratio in that column would print a module's Ce beside another's as a decimal"
    width = max([len("module")] + [len(n) for n in mods])
    header = (
        f"{'module':<{width}}  {'LOC':>5}  {'fns':>3}  {'LOC/fn':>7}  "
        f"{'Ca':>3}  {'Ce':>3}  {'I':>5}  depends-on"
    )
    print(header)
    for name, m in mods.items():
        depth = m["depth"]
        loPFN = f"{depth['loc_per_fn']:.1f}" if "loc_per_fn" in depth else "—"
        inst = f"{m['instability']:.2f}"
        deps = ", ".join(m["depends_on"]) if m["depends_on"] else "—"
        print(
            f"{name:<{width}}  {m['loc']:>5}  {m['functions']:>3}  {loPFN:>7}  "
            f"{m['ca']:>3}  {m['ce']:>3}  {inst:>5}  {deps}"
        )
    total_fns = sum(m["functions"] for m in mods.values())
    cyc = "; ".join(" → ".join(s) for s in scan_result["cycles"]) or "none"
    print(
        f"nodes={len(mods)} · functions={total_fns} · "
        f"module-edges={len(scan_result['edges'])} · cycles: {cyc}"
    )
    print_sdp(scan_result)
    print("(intermediate, interpretive tiers live in --churn; the gate lives in scanners/test/complexity.test.mjs)")


def write_baseline_file(root, scan_result):
    baseline_path = root / ".complexity-baseline.json"
    baseline_path.write_text(json.dumps(build_baseline(root, scan_result), indent=2) + "\n")
    assert baseline_path.is_file() and baseline_path.stat().st_size > 0, f"the baseline written for {len(scan_result['modules'])} modules left {baseline_path} holding {baseline_path.stat().st_size if baseline_path.is_file() else 'no file'} bytes — an empty baseline reads back as a graph with no rules, and every upward edge and depth budget is lost silently"
    assert len(json.loads(baseline_path.read_text())["rules"]["A3_depth"]) == len(scan_result["modules"]), f"the baseline read back off disk carries one A3 depth budget per scanned module, and it carries {len(json.loads(baseline_path.read_text())['rules']['A3_depth'])} for {len(scan_result['modules'])} — a file that lost budgets while writing is not empty, and the gate reads back the budgets it never got"
    print(f"baseline written: {baseline_path} ({len(scan_result['modules'])} modules, {len(scan_result['edges'])} edges)")


def append_churn_tier(root, scan_result):
    assert isinstance(scan_result["modules"], dict), f"the interpretive churn tier is appended to a scan that carries one row per module and got {type(scan_result['modules']).__name__} — the churn/KLOC ratios are per module's lines of code, and with anything else here every file is reported without one"
    churn, coupling = collect_churn(root, scan_result)
    assert all(entry["revisions"] > 0 for entry in churn.values()), f"the churn tier appends one entry per file the history names, and {[path for path, entry in churn.items() if entry['revisions'] < 1]} came in at zero revisions — a file read as untouched would drop out of the top six the summary prints"
    scan_result["churn"] = churn
    scan_result["logical_coupling"] = coupling


def print_churn_summary(scan_result):
    if "churn" not in scan_result:
        return
    churn = scan_result["churn"]
    assert isinstance(churn, dict), f"the churn summary ranks the per-file revisions the tier recorded and got {type(churn).__name__} — sorting anything else here compares characters against revision counts and names the wrong files"
    top = sorted(churn.items(), key=lambda kv: (-kv[1]["revisions"], kv[0]))[:6]
    assert len(top) <= 6, f"the summary names the six hottest files of the {len(churn)} it ranks, and it holds {len(top)} — a longer list would print the whole history tier where the interpretive top six belongs"
    print("churn top-6 (interpretive — never gated):")
    for f, entry in top:
        k = entry.get("churn_per_kloc")
        print(f"  {f}: {entry['revisions']} revisions" + (f", {k}/KLOC" if k is not None else ""))
    coupling = scan_result.get("logical_coupling")
    if coupling:
        print("logical coupling (interpretive — never gated):")
        for c in coupling[:6]:
            print(f"  {c['files'][0]} ↔ {c['files'][1]}: {c['shared']} shared revisions ({c['pct']:.0%})")
