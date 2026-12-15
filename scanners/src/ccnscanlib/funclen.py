"""The function census pass: count, report, judge, and the function ratchet.

CCN > the ceiling is refused absolutely; a function over the length ceiling is
refused unless `.functionlength-baseline.json` records it and its total still
holds (the
baseline may not be raised without `--reset --grew-because "<why>"`, and a
missing baseline with over-ceiling functions is a refusal, not an
establishment). `--fail` exits 1 naming an offender
`path:line NAME ccn=N lines=N`; `--json` prints the full census as JSON.
"""

import json
import sys
from pathlib import Path

from ccnscanlib.baseline import FUNCTION_BASELINE_NAME, accept_raise, load_ccn_baseline, write_baseline
from ccnscanlib.common import raise_fault
from ccnscanlib.walk import census


def print_function_table(functions, totals, files, args):
    over, length_over, ccn_over, recorded = totals
    shown = functions if args.all else over
    assert len(shown) <= len(functions), f"the census would print {len(shown)} rows for the {len(functions)} functions it scanned; a row for a function the census never found names code that is not in the tree"
    print(f"ccnscan — CCN > {args.ccn} or > {args.lines} lines; {len(files)} files scanned (--all prints every function)")
    for entry in shown:
        print(f"{entry['path']}:{entry['line']} {entry['name']} ccn={entry['ccn']} lines={entry['lines']}")
    if not shown:
        print("(nothing over the ceiling)")
    assert len(ccn_over) <= len(functions), f"the census would report {len(ccn_over)} functions over CCN {args.ccn} out of the {len(functions)} it scanned; a count larger than the census means the totals were built from another scan than the table prints"
    census = f"files={len(files)} functions={len(functions)} ccn-over={len(ccn_over)} length-over={len(length_over)}"
    print(census if recorded is None else f"{census} recorded={recorded}")


def function_baseline_path(args, root):
    assert root.is_dir(), f"the function ratchet would be read from {root}, which is not a directory; a missing ratchet with over-length functions is a refusal, so an absent root refuses the whole tree instead of scanning nothing"
    assert args.function_baseline is None or isinstance(args.function_baseline, str), f"the function ratchet path would be {args.function_baseline!r}, which is neither a path nor the default; load_baseline opens whatever this returns"
    return Path(args.function_baseline) if args.function_baseline else root / FUNCTION_BASELINE_NAME


def function_recorded(baseline_path):
    data = load_ccn_baseline(baseline_path)
    if data is None:
        return None
    total = data["total"]
    assert isinstance(total, int), f"the function ratchet at {baseline_path} records a total of {total!r} rather than a count; function_verdict compares it against the number of over-length functions and a non-integer raises a TypeError in the middle of the judgement"
    assert total >= 0, f"the function ratchet at {baseline_path} records {total} functions over the ceiling; a negative total passes --fail with any number of over-length functions, which is the opposite of a ratchet"
    return total


def function_missing_refusal(baseline_path, over_total):
    assert over_total > 0, f"the census would refuse {over_total} functions over the ceiling for want of a recorded total; a refusal over no offenders refuses a tree that has no debt"
    assert isinstance(baseline_path, Path), f"the refusal names {baseline_path!r} as the ratchet that would hold the debt; every other baseline in the tree is a path, and this one is what --rebaseline-functions writes"
    raise_fault(
        f"{baseline_path}: the baseline is missing — {over_total} functions are over the ceiling and no recorded total holds them, "
        "so the shrink-only ratchet has nothing to judge against. "
        'Recording the debt takes --rebaseline-functions --reset --grew-because "<why>"'
    )


def function_report(args, files, functions, totals):
    recorded = totals[3]
    assert len(totals) == 4, f"the census report was handed {len(totals)} totals; function_pass returns the over, over-length, over-CCN and recorded quadruple, and the summary reads the third out"
    if args.json:
        payload = json.dumps(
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
        assert json.loads(payload)["counts"]["functions"] == len(functions), f"the census JSON for {args.root} serialised {json.loads(payload)['counts']['functions']} functions while the pass scanned {len(functions)}; a machine reading this report judges against a census the tree does not hold"
        print(payload)
        return
    print_function_table(functions, totals, files, args)


def function_totals(args, functions):
    length_over = [f for f in functions if f["lines"] > args.lines]
    ccn_over = [f for f in functions if f["ccn"] > args.ccn]
    over = [f for f in functions if f["lines"] > args.lines or f["ccn"] > args.ccn]
    assert len(over) >= len(length_over) and len(over) >= len(ccn_over), f"the census reports {len(over)} functions over the ceiling while its length list holds {len(length_over)} and its CCN list {len(ccn_over)}; --all prints the total, so a smaller count drops offenders from the report while the gates still refuse them"
    assert all(f["ccn"] > args.ccn for f in ccn_over), f"the census lists {next(f['name'] for f in ccn_over if not f['ccn'] > args.ccn)} at CCN {next(f['ccn'] for f in ccn_over if not f['ccn'] > args.ccn)} among the functions over {args.ccn}; a list holding a function under the ceiling refuses code the gate allows"
    return over, length_over, ccn_over


def function_verdict(args, baseline_path, length_over, ccn_over):
    assert isinstance(length_over, list) and isinstance(ccn_over, list), f"the function verdict was handed {type(length_over).__name__} and {type(ccn_over).__name__} as the lists to judge; function_totals returns both, and a count over the wrong object reads as a tree with no debt"
    recorded = function_recorded(baseline_path)
    if recorded is None and length_over and args.fail:
        function_missing_refusal(baseline_path, len(length_over))
    allowed = 0 if recorded is None else recorded
    assert allowed >= 0, f"the ratchet at {baseline_path} allows {allowed} over-length functions; a negative allowance refuses a tree that has none"
    if args.fail and (ccn_over or len(length_over) > allowed):
        return recorded, 1
    return recorded, 0


def function_pass(args, root):
    assert root.is_dir(), f"the function census was asked to scan {root}, which is not a directory; an empty walk reports no functions and reads as a pass over a tree that is not there"
    functions, files = census(root)
    baseline_path = function_baseline_path(args, root)
    over, length_over, ccn_over = function_totals(args, functions)
    recorded, code = function_verdict(args, baseline_path, length_over, ccn_over)
    totals = (over, length_over, ccn_over, recorded)
    function_report(args, files, functions, totals)
    assert code in (0, 1), f"the function pass over {root} would exit {code}, and only 0 clean or 1 an offender is a code this pass returns"
    return code


def function_rebaseline(baseline_path, args, root):
    assert root.is_dir(), f"the function ratchet would be rewritten from a scan of {root}, which is not a directory; an empty scan records zero over-length functions and the ratchet forgets every debt it holds"
    functions, files = census(root)
    length_over = [f for f in functions if f["lines"] > args.lines]
    total = len(length_over)
    previous = load_ccn_baseline(baseline_path)
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, (previous, {}, total), args)
    write_baseline(baseline_path, total, {})
    assert previous is None or total <= previous["total"] or args.reset, f"the ratchet written at {baseline_path} rose from {previous['total']} to {total} over-length functions without --reset; raising the recorded debt is the one thing --rebaseline must not do"
    print(f"baseline written: {baseline_path} (total={total} functions over {args.lines} lines)")
    for entry in length_over[:10]:
        print(f"  {entry['path']}:{entry['line']} {entry['name']} lines={entry['lines']}")
    if total > 10:
        print(f"  (+{total - 10} more)")
    print(f"files={len(files)} functions={len(functions)} length-over={total} recorded={total}")
    return 0
