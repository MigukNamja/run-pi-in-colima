"""Output shaping: the A3 budgets, the upward-edge baseline, the human table, the
churn summary."""

import json
import math

from .churn import collect_churn
from .echelon import load_manifest, upward_edges
from .lex import die


def build_baseline(root, scan_result):
    if scan_result["cycles"]:
        die(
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
    return {
        "rules": {
            "A1_cycles": scan_result["cycles"],
            "A3_depth": a3,
            "A4_upward_edges": upward_edges(scan_result, load_manifest(root)),
        }
    }


def print_sdp(scan_result):
    mods = scan_result["modules"]
    sdp = [(a, b) for a, b in scan_result["edges"] if mods[a]["instability"] < mods[b]["instability"]]
    print(f"SDP (report only, never gated): {len(sdp)} edge(s) to a module with higher instability")
    for a, b in sdp:
        print(f"  {a} (I={mods[a]['instability']:.2f}) → {b} (I={mods[b]['instability']:.2f})")


def print_table(scan_result):
    mods = scan_result["modules"]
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
    print("(intermediate, interpretive tiers live in --churn; the gate lives in bin/lib/ccnscanlib/test/complexity.test.mjs)")


def write_baseline_file(root, scan_result):
    baseline_path = root / ".complexity-baseline.json"
    baseline_path.write_text(json.dumps(build_baseline(root, scan_result), indent=2) + "\n")
    print(f"baseline written: {baseline_path} ({len(scan_result['modules'])} modules, {len(scan_result['edges'])} edges)")


def append_churn_tier(root, scan_result):
    churn, coupling = collect_churn(root, scan_result)
    scan_result["churn"] = churn
    scan_result["logical_coupling"] = coupling


def print_churn_summary(scan_result):
    if "churn" not in scan_result:
        return
    churn = scan_result["churn"]
    top = sorted(churn.items(), key=lambda kv: (-kv[1]["revisions"], kv[0]))[:6]
    print("churn top-6 (interpretive — never gated):")
    for f, entry in top:
        k = entry.get("churn_per_kloc")
        print(f"  {f}: {entry['revisions']} revisions" + (f", {k}/KLOC" if k is not None else ""))
    coupling = scan_result.get("logical_coupling")
    if coupling:
        print("logical coupling (interpretive — never gated):")
        for c in coupling[:6]:
            print(f"  {c['files'][0]} ↔ {c['files'][1]}: {c['shared']} shared revisions ({c['pct']:.0%})")
