"""The function census pass: count, report, judge, and the function ratchet.

CCN > the ceiling is refused absolutely; a function over the length ceiling is
refused unless `.functionlength-baseline.json` records it and its total still
holds (ADR-0055's third amendment, tightened by ADR-0059 decision 4: the
baseline may not be raised without `--reset --grew-because "<why>"`, and a
missing baseline with over-ceiling functions is a refusal, not an
establishment). `--fail` exits 1 naming an offender
`path:line NAME ccn=N lines=N`; `--json` prints the full census as JSON.
"""

import json
import sys
from pathlib import Path

from ccnscanlib.baseline import FUNCTION_BASELINE_NAME, accept_raise, load_baseline, write_baseline
from ccnscanlib.common import die
from ccnscanlib.walk import census


def print_table(functions, totals, files, args, recorded=None):
    over, length_over, ccn_over = totals
    print(f"ccnscan — CCN > {args.ccn} or > {args.lines} lines; {len(files)} files scanned (--all prints every function)")
    shown = functions if args.all else over
    for entry in shown:
        print(f"{entry['path']}:{entry['line']} {entry['name']} ccn={entry['ccn']} lines={entry['lines']}")
    if not shown:
        print("(nothing over the ceiling)")
    census = f"files={len(files)} functions={len(functions)} ccn-over={len(ccn_over)} length-over={len(length_over)}"
    print(census if recorded is None else f"{census} recorded={recorded}")


def function_baseline_path(args, root):
    return Path(args.function_baseline) if args.function_baseline else root / FUNCTION_BASELINE_NAME


def function_recorded(baseline_path):
    data = load_baseline(baseline_path)
    return None if data is None else data["total"]


def function_missing_refusal(baseline_path, over_total):
    die(
        f"{baseline_path}: the baseline is missing — {over_total} functions are over the ceiling and no recorded total holds them, "
        "so the shrink-only ratchet has nothing to judge against (ADR-0055's third amendment). "
        'Recording the debt takes --rebaseline-functions --reset --grew-because "<why>"'
    )


def function_report(args, files, functions, totals, recorded):
    if args.json:
        print(
            json.dumps(
                {
                    "root": args.root,
                    "thresholds": {"ccn": args.ccn, "lines": args.lines},
                    "counts": {
                        "files": len(files),
                        "functions": len(functions),
                        "ccn_over": len(totals[2]),
                        "length_over": len(totals[1]),
                        "recorded": recorded,
                    },
                    "functions": functions,
                },
                indent=2,
            )
        )
        return
    print_table(functions, totals, files, args, recorded)


def function_totals(args, functions):
    length_over = [f for f in functions if f["lines"] > args.lines]
    ccn_over = [f for f in functions if f["ccn"] > args.ccn]
    over = [f for f in functions if f["lines"] > args.lines or f["ccn"] > args.ccn]
    return over, length_over, ccn_over


def function_verdict(args, baseline_path, length_over, ccn_over):
    recorded = function_recorded(baseline_path)
    if recorded is None and length_over and args.fail:
        function_missing_refusal(baseline_path, len(length_over))
    allowed = 0 if recorded is None else recorded
    if args.fail and (ccn_over or len(length_over) > allowed):
        return recorded, 1
    return recorded, 0


def function_pass(args, root):
    functions, files = census(root)
    totals = function_totals(args, functions)
    baseline_path = function_baseline_path(args, root)
    recorded, code = function_verdict(args, baseline_path, totals[1], totals[2])
    function_report(args, files, functions, totals, recorded)
    if code:
        sys.exit(code)


def function_rebaseline(baseline_path, args, root):
    functions, files = census(root)
    length_over = [f for f in functions if f["lines"] > args.lines]
    total = len(length_over)
    previous = load_baseline(baseline_path)
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, previous, {}, total, args)
    write_baseline(baseline_path, total, {})
    print(f"baseline written: {baseline_path} (total={total} functions over {args.lines} lines)")
    for entry in length_over[:10]:
        print(f"  {entry['path']}:{entry['line']} {entry['name']} lines={entry['lines']}")
    if len(length_over) > 10:
        print(f"  (+{len(length_over) - 10} more)")
    print(f"files={len(files)} functions={len(functions)} length-over={total} recorded={total}")
    return 0
