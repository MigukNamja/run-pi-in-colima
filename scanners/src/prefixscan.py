#!/usr/bin/env python3
import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True

from ccnscanlib.common import die
from prefixscanlib.baseline import BASELINE_NAME, load_entries
from prefixscanlib.check import judge
from prefixscanlib.fix import run_fix
from prefixscanlib.rebaseline import rebaseline
from prefixscanlib.report import render, view
from prefixscanlib.walk import derived_copies, scan_tree


def build_parser():
    parser = argparse.ArgumentParser(description="prefixscan — five or more files sharing a hyphen prefix in a src or test folder (#842)")
    parser.add_argument("root", nargs="?", default=".")
    parser.add_argument("--check", action="store_true", help="read-only: exit 1 on a violation not in the baseline")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--fix", nargs="?", const=".", default=None, metavar="DIR", help="git mv each violating prefix of DIR (default: every folder) into <prefix>/ and rewrite references; exit 2 on a refusal")
    parser.add_argument("--baseline", default=None, metavar="PATH", help=f"default {BASELINE_NAME} at the root")
    parser.add_argument("--rebaseline", action="store_true")
    parser.add_argument("--reset", action="store_true")
    parser.add_argument("--grew-because", default=None, metavar="WHY")
    return parser


def report_run(root, items, entries, path, args):
    if entries is None and items:
        die(f"{path}: the baseline is missing while {len(items)} prefixes violate — create it with --rebaseline --reset --grew-because \"<why>\"")
    held, derived = set(entries or []), derived_copies(root, items)
    views = [view(item, held, derived) for item in items]
    problems = judge(root, items, entries, path)
    print(render(views, problems, args.json))
    return 1 if problems and args.check else 0


def main():
    args = build_parser().parse_args()
    root = Path(args.root).resolve()
    if not root.is_dir():
        die(f"{root} is not a directory — pass the tree to scan as the first argument")
    path = Path(args.baseline) if args.baseline else root / BASELINE_NAME
    items = scan_tree(root)
    if args.fix is not None:
        sys.exit(run_fix(root, items, args.fix, path, args.json))
    entries = load_entries(path)
    if args.rebaseline:
        sys.exit(rebaseline(path, entries, items, args))
    sys.exit(report_run(root, items, entries, path, args))


if __name__ == "__main__":
    main()
