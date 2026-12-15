#!/usr/bin/env python3
"""graphscan — measure the shell module graph (issue #136, map #133/#134).

Universe: every *.sh file under ROOT/bin, recursive — survives subdirectory
phase modules; .tpl never matches; the scanner itself is .py. A module is a
file, named by its basename; duplicate module basenames fail loudly.

Correctness requirements (each pinned by a corpus case in
scanners/test/complexity.test.mjs — they ARE the research note's §3.2 hazards):
- Comment stripping is line-wise and quote-aware: full-line comments are
  dropped, trailing `#…` is stripped — a name mentioned only in a comment is
  not a call (comment-mention).
- Function definitions follow the house prefix convention, anchored at
  column 0 (a nested, indented definition belongs to its enclosing
  function, not to the module surface):
  ^([a-z][a-z0-9]*_[a-z0-9_]+)\\s*\\(\\) on comment-stripped lines.
- Edges: (a) a module's stripped text naming another module's defined
  function (function-level resolution through the defining module);
  (b) an explicit `source` line whose path resolves to exactly one known
  module — both the quoted-$SCRIPT_DIR and the repo-relative
  line-continued idioms (source-idioms). Self-edges are excluded
  (self-edge). A function name defined by two modules is a loud failure
  naming both definitions — never guess (name-collision).

Modes:
  (default)        human table: module, LOC, fns, LOC/fn, Ca, Ce, I,
                   depends-on; summary counts; cycles
  --json           machine shape: {modules:{<name>:{path,loc,functions,
                   function_names,depth,ca,ce,instability,depends_on}},
                   edges:[[from,to],…],cycles:[…]} — depth is
                   {"loc_per_fn": <float>} when functions > 0, else
                   {"loc": <int>}
  --gate           the echelon gate (#917): manifest coverage, new-module range,
                   upward edges against the shrink-only baseline, the Ce
                   ceiling, stale baseline lines; with --base REF (default
                   $VERIFY_BASE) also the diff rules, judged by the base ref's
                   own copy of the checker. Exit 0 clean, 1 findings, 2 infra
  --growth         modules whose Ce rose over 30 days; exit 1 when any
  --churn          appends the interpretive tier — per-file revisions and
                   churn/KLOC for bin/, logical_coupling pairs (≥5 shared
                   and ≥50%) from `git log --branches --tags --remotes
                   --no-merges -n 300 --name-only`. Durable refs only —
                   never other worktrees' HEADs, which peers add and remove
                   mid-run. History-shaped (note §2.4): NEVER in the
                   baseline, NEVER gated.
  --register       add a manifest entry for every module that has none, at the
                   lowest legal echelon (deepest dependency, else 0), drop
                   entries that match no module, then rebaseline; the gate
                   still judges the result
  --rebaseline     write .complexity-baseline.json from the current scan
                   (A3 budgets are the ceil of the current ratios; refuses
                   on cycles — A1 is zero-tolerance and unbaselined)

Stdlib only; no network. The gate: A1/A3 in test/complexity.test.mjs, the echelon rules in --gate.
"""

import argparse
import json
import os
import sys
from pathlib import Path

from graphscanlib.gate import run_gate
from graphscanlib.growth import run_growth
from graphscanlib.lex import GraphFault, raise_graph_fault
from graphscanlib.register import register_modules
from graphscanlib.report import append_churn_tier, print_churn_summary, print_table, write_baseline_file
from graphscanlib.scan import scan
from graphscanlib.tamper import tamper_check


def run_mode(args, root):
    assert isinstance(root, Path), f"run_mode judges the module graph beneath {root}, and every mode reads the bin/**/*.sh universe under it"
    mode = None
    if args.gate:
        mode = run_gate(root, args.base)
    elif args.growth:
        mode = run_growth(root, as_json=args.json)
    elif args.tamper_check:
        findings, culprits, notes = tamper_check(root, args.base)
        lines = [f"FINDING {f}" for f in findings] + [f"CULPRIT {c}" for c in sorted(culprits)] + [f"NOTE {n}" for n in notes]
        mode = (1 if findings else 0), lines
    assert mode is None or len(mode) == 2, f"the mode run_mode ran returned {mode!r}, and every mode hands its exit code back beside the lines it reports"
    return mode


def emit_scan(args, root):
    assert isinstance(root, Path), f"emit_scan walks the modules beneath {root} and scans every file it finds under it"
    scan_result = scan(root)
    assert all(isinstance(meta["loc"], int) for meta in scan_result["modules"].values()), f"the {len(scan_result['modules'])} modules the scan of {root} read are each counted in lines, and {[name for name, meta in scan_result['modules'].items() if not isinstance(meta['loc'], int)]} carry a length that is not a count"
    if args.register:
        added, dropped = register_modules(root, scan_result)
        for name, value in added.items():
            print(f"registered {name} at echelon {value}")
        for name in dropped:
            print(f"dropped orphan echelon {name}")
    if args.rebaseline or args.register:
        write_baseline_file(root, scan_result)
        return
    if args.churn:
        append_churn_tier(root, scan_result)
    if args.json:
        print(json.dumps(scan_result, indent=2))
        return
    print_table(scan_result)
    print_churn_summary(scan_result)


def main():
    ap = argparse.ArgumentParser(add_help=True, description=__doc__.splitlines()[0])
    ap.add_argument("root", nargs="?", default=".", help="repo root (universe: <root>/bin/**/*.sh)")
    ap.add_argument("--json", action="store_true", help="machine-readable scan shape")
    ap.add_argument("--churn", action="store_true", help="append the interpretive history tier")
    ap.add_argument("--gate", action="store_true", help="the echelon gate (exit 0 clean, 1 findings, 2 infra error)")
    ap.add_argument("--tamper-check", action="store_true", help="the diff-against-base rules, run by the base ref's own copy")
    ap.add_argument("--base", default=os.environ.get("VERIFY_BASE"), help="base ref for the diff rules (default $VERIFY_BASE)")
    ap.add_argument("--growth", action="store_true", help="modules whose Ce rose over 30 days (exit 1 when any)")
    ap.add_argument("--rebaseline", action="store_true", help="write .complexity-baseline.json")
    ap.add_argument("--register", action="store_true", help="add a manifest entry for every new module at the lowest legal echelon, drop orphans, then rebaseline")
    args = ap.parse_args()

    root = Path(args.root)
    if args.rebaseline and args.churn:
        raise_graph_fault("--rebaseline never records churn (note §2.4: history-shaped, unratchetable)")

    mode = run_mode(args, root.resolve())
    if mode is not None:
        assert mode[0] in (0, 1, 2), f"the mode graphscan ran over {root} exited {mode[0]}, and only 0 clean, 1 findings or 2 infra error is a code the caller reads"
        assert all(isinstance(line, str) for line in mode[1]), f"the {len(mode[1])} lines the mode reported for {root} are the run's whole output, and {[line for line in mode[1] if not isinstance(line, str)]} would raise inside the join instead of printing"
        print("\n".join(mode[1]))
        sys.exit(mode[0])

    emit_scan(args, root)


if __name__ == "__main__":
    try:
        main()
    except GraphFault as fault:
        sys.exit(fault.code)
