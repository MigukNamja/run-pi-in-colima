#!/usr/bin/env python3
"""graphscan — measure the shell module graph (issue #136, map #133/#134).

Universe: every *.sh file under ROOT/bin, recursive — survives subdirectory
phase modules; .tpl never matches; the scanner itself is .py. A module is a
file, named by its basename; duplicate module basenames fail loudly.

Correctness requirements (each pinned by a corpus case in
bin/lib/ccnscanlib/test/complexity.test.mjs — they ARE the research note's §3.2 hazards):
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
  --churn          appends the interpretive tier — per-file revisions and
                   churn/KLOC for bin/, logical_coupling pairs (≥5 shared
                   and ≥50%) from `git log --branches --tags --remotes
                   --no-merges -n 300 --name-only`. Durable refs only —
                   never other worktrees' HEADs, which peers add and remove
                   mid-run. History-shaped (note §2.4): NEVER in the
                   baseline, NEVER gated.
  --rebaseline     write .complexity-baseline.json from the current scan
                   (A3 budgets are the ceil of the current ratios; refuses
                   on cycles — A1 is zero-tolerance and unbaselined)

Stdlib only; no network. The gate (A1–A4) lives in test/complexity.test.mjs.
"""

import argparse
import json
from pathlib import Path

from graphscanlib.lex import die
from graphscanlib.report import append_churn_tier, print_churn_summary, print_table, write_baseline_file
from graphscanlib.scan import scan


def main():
    ap = argparse.ArgumentParser(add_help=True, description=__doc__.splitlines()[0])
    ap.add_argument("root", nargs="?", default=".", help="repo root (universe: <root>/bin/**/*.sh)")
    ap.add_argument("--json", action="store_true", help="machine-readable scan shape")
    ap.add_argument("--churn", action="store_true", help="append the interpretive history tier")
    ap.add_argument("--rebaseline", action="store_true", help="write .complexity-baseline.json")
    args = ap.parse_args()

    root = Path(args.root)
    if args.rebaseline and args.churn:
        die("--rebaseline never records churn (note §2.4: history-shaped, unratchetable)")

    scan_result = scan(root)

    if args.rebaseline:
        write_baseline_file(root, scan_result)
        return

    if args.churn:
        append_churn_tier(root, scan_result)

    if args.json:
        print(json.dumps(scan_result, indent=2))
        return

    print_table(scan_result)
    print_churn_summary(scan_result)


if __name__ == "__main__":
    main()
