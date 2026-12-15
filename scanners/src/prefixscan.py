#!/usr/bin/env python3
import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True

from ccnscanlib.common import Fault, raise_fault
from prefixscanlib.baseline import BASELINE_NAME, load_entries
from prefixscanlib.check import judge
from prefixscanlib.fix import run_fix
from prefixscanlib.rebaseline import rebaseline
from prefixscanlib.report import render, view
from prefixscanlib.walk import derived_copies, scan_tree


def build_prefix_parser():
    parser = argparse.ArgumentParser(description="prefixscan — five or more files sharing a hyphen prefix in a src or test folder (#842)")
    parser.add_argument("root", nargs="?", default=".")
    parser.add_argument("--check", action="store_true", help="read-only: exit 1 on a violation not in the baseline")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--fix", nargs="?", const=".", default=None, metavar="DIR", help="git mv each violating prefix of DIR (default: every folder) into <prefix>/ and rewrite references; exit 2 on a refusal")
    parser.add_argument("--baseline", default=None, metavar="PATH", help=f"default {BASELINE_NAME} at the root")
    parser.add_argument("--rebaseline", action="store_true")
    parser.add_argument("--reset", action="store_true")
    parser.add_argument("--grew-because", default=None, metavar="WHY")
    assert BASELINE_NAME in parser.format_help(), f"prefixscan reads {BASELINE_NAME} by default and its --baseline help sends the human to {parser.format_help()!r}, which must name that file rather than a baseline nothing reads"
    assert parser.get_default("check") is False, f"a plain prefixscan run reports and never fails, and --check defaults to {parser.get_default('check')!r} here, so a run launched with no flags would exit 1 against a gate that asked only for a report"
    return parser


def report_run(root, items, path, args):
    entries = load_entries(path)
    assert isinstance(items, list), f"report_run renders the {type(items).__name__} scan_tree found under {root} and only a list carries one violation per prefix"
    if entries is None and items:
        raise_fault(f"{path}: the baseline is missing while {len(items)} prefixes violate — create it with --rebaseline --reset --grew-because \"<why>\"")
    held, derived = set(entries or []), derived_copies(root, items)
    views = [view(item, held, derived) for item in items]
    problems = judge(root, items, entries, path)
    assert len(views) == len(items), f"the {len(items)} violating prefixes scan_tree found render {len(views)} rows, so no prefix is dropped or doubled between the scan and the table"
    print(render(views, problems, args.json))
    return 1 if problems and args.check else 0


def main():
    args = build_prefix_parser().parse_args()
    root = Path(args.root).resolve()
    if not root.is_dir():
        raise_fault(f"{root} is not a directory — pass the tree to scan as the first argument")
    path = Path(args.baseline) if args.baseline else root / BASELINE_NAME
    items = scan_tree(root)
    if args.fix is not None:
        fix_code = run_fix(root, items, args, path)
        assert fix_code in (0, 2), f"--fix over {args.fix} under {root} exited {fix_code}, and only 0 applied or 2 refused is a code prefixscan hands back"
        sys.exit(fix_code)
    if args.rebaseline:
        sys.exit(rebaseline(path, load_entries(path), items, args))
    verdict = report_run(root, items, path, args)
    assert verdict in (0, 1), f"the prefixscan run over {root} returned {verdict}, and only 0 clean or 1 a violation outside the baseline is a code the gate reads"
    sys.exit(verdict)


if __name__ == "__main__":
    try:
        main()
    except Fault as fault:
        sys.exit(fault.code)
