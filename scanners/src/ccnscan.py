#!/usr/bin/env python3
"""ccnscan — the per-function complexity census (issue #622).

Nothing else in this repo measures a *function*: the complexity gate reads the
module graph (scanners/src/graphscan.py, rules A1-A4) and never looks inside a body;
repowise's ratchet reports severity markers on changed files, not counts. This
scanner is the one measurement, owned here, stdlib only, and — until #626 wires
it — it refuses nothing.

THE NUMBER. CCN = 1 + decision points, and a decision point is exactly:

  if · else-if (the `if`) · for · while · until · case (one per pattern
  branch, so a fallthrough pair counts twice) · catch · && · || · ?? · ?:
  (a ternary) · and, inside a bash `[[ … ]]`, the `-a` / `-o` operators.

LENGTH. The function's extent in source lines, signature through the closing
brace. Explicitly NOT counted: nesting depth, parameter count, token count,
`else` on its own, `default:` in a switch, `finally`, nesting of any kind.

LANGUAGES. `.mjs .cjs .js .ts .mts` through one JS-family tokenizer (strings,
regex literals, template literals with their `${…}` expressions, and comments
are lexed, never pattern-matched); `.sh` through one bash tokenizer (`$()`,
`${…}`, `$((…))`, heredoc bodies, quotes and comments are opaque); `.py`
through a keyword counter over quote-and-comment-masked lines.

OPAQUE BY CHOICE. A template's literal text and a command substitution's body
are text, not statements: decisions inside a `$( … )` are not counted, and a
brace inside either cannot close a body. Both are corpus cases, because both
are exactly what a brace-counting probe gets wrong (and did: a three-line
logging function read CCN 66 in the throwaway probe #622 was filed from).

FUNCTION LENGTH (#658). The ceiling is 75 lines,
and while the cleave wave is in flight it is enforced through a shrink-only
ratchet: `.functionlength-baseline.json` records how many functions the
landing tree carried over the length ceiling (`{"total": N}`), a scan refuses
only when that count rises past the record, and `--rebaseline-functions`
lowers it as the wave pays the debt down — a raise needs the explicit
`--rebaseline-functions --reset --grew-because "<why>"` pair, exactly as the
file baseline does. The count, not a
per-function list: a function's identity is not stable across the split that
pays it down, so an entry keyed on a name or a line would go stale on the very
landing it exists to record. CCN 10 is never ratcheted: a function over it is
refused whatever the record says, so the interim count can only ever hold
length debt. A baseline that is missing is not a refusal while
the tree is clean — there is no debt for it to hold — and it is a refusal of
the scan (exit 2), never a pass, when functions are over the ceiling and no
total records them. The baseline is temporary by ruling: it is deleted, and
the ceiling goes absolute, before #641 closes.

FILE LENGTH (--files, issue #657). The same walk also judges whole
files: `.mjs .cjs .js .ts .mts .sh .py .awk .tpl` at a 300-line ceiling, JSON
data at 400 (package-lock.json and the complexity baseline are excluded by
name — generated, never edited), plus the extensionless scripts under
`.githooks/`, which a suffix walk would miss. Lines are physical (count of
`splitlines`); no lexical reading at all — a file's length is text. A file
over its kind's ceiling with no baseline entry is refused absolutely; a file
recorded in `.filelength-baseline.json` is refused only for growing past its
recorded length (the shrink-only ratchet: entries are
written by `--rebaseline`, a rebaseline refuses to raise the recorded total
without the explicit `--reset --grew-because "<why>"` pair, which prints every
entry it raises, and an entry is dropped when its file reaches the ceiling or
is deleted).
`--fail` exits 1 naming an offender `path lines=N ceiling=300` (or
`ceiling=400`, or `recorded=N`); exit 2 is reserved for a missing, unparsable
or stale baseline and an unreadable file.

SOFT LIMIT (--soft, #834). A warning, never a failure: new files (absent at
the merge-base, or any status but a pure R100 rename; untracked non-ignored
files included) over 200 lines, and functions over 50 lines inside them. The
base is --base, $VERIFY_BASE, origin/main, then main; none prints
`soft limit: skipped (no base ref)`. Always exits 0. The hard ceilings above
still decide pass or fail.

EXCLUSIONS, named here and pinned in scanners/test/ccnscan/census.test.mjs:
  node_modules/ · tmp/ · coverage/ · .git/ · .scratch/ · dist/ ·
  .venv/ · __pycache__/ · harness/fixtures/ ·
  .sandcastle/ (provisioned output — it carries rendered copies of
  afk-run/src, herdr/src, credential-proxy/src, vmguard/src and tui-run/src,
  byte-identical to their sources and refused on drift by
  guards/servicefolder.test.mjs; editing one is never the fix, so counting one
  would double-count the tree).

OUTPUT. `path:line function ccn=N lines=M`, worst first, plus --json — and a
census line whose two counts are never merged, because they mean different
things: `files=… functions=… ccn-over=K length-over=L recorded=M`. K is judged
absolutely and M never covers it; L is judged against M. Exit 0 in
report-only mode whatever it finds; `--fail` exits 1 when any function is over
either ceiling or the length over-count rises past the recorded total, naming
every offender; 2 when the scanner cannot do its job, or when functions are
over the length ceiling and no baseline records them.

NEVER GUESS. A body whose extent cannot be found fails loudly with the path and
line that defeated the scanner. An unreported function would read as a small
one, which is the bug this ticket exists to kill (#136: never guess).
"""

import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True

from ccnscanlib.baseline import BASELINE_NAME, FUNCTION_BASELINE_NAME
from ccnscanlib.common import Fault, die
from ccnscanlib.filepass import file_args_given, file_pass
from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING
from ccnscanlib.funclen import function_baseline_path, function_pass, function_rebaseline
from ccnscanlib.softscan import soft_pass
from ccnscanlib.walk import CCN_CEILING, LINES_CEILING


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("root", nargs="?", default=".", help="repo root (default: the whole tree)")
    parser.add_argument("--json", action="store_true", help="machine-readable census")
    parser.add_argument("--ccn", type=int, default=CCN_CEILING, help=f"CCN ceiling (default {CCN_CEILING})")
    parser.add_argument("--lines", type=int, default=LINES_CEILING, help=f"length ceiling (default {LINES_CEILING})")
    parser.add_argument("--ceilings", action="store_true", help="print the function ceilings as `ccn=N lines=M` and exit; the one place other tools read them from")
    parser.add_argument("--fail", action="store_true", help="exit 1 when a function is over the ceiling (#626)")
    parser.add_argument("--all", action="store_true", help="print every function, not just the over-ceiling ones")
    parser.add_argument("--files", action="store_true", help="judge file lengths instead of functions (#657)")
    parser.add_argument("--max-file-lines", type=int, default=None, metavar="N", help=f"code file ceiling (default {FILE_LINES_CEILING})")
    parser.add_argument("--max-data-lines", type=int, default=None, metavar="N", help=f"JSON data ceiling (default {DATA_LINES_CEILING})")
    parser.add_argument("--soft", action="store_true", help="warn about new files over 200 lines and functions over 50 in them; always exits 0 (#834)")
    parser.add_argument("--base", metavar="REF", default=None, help="with --soft: the base ref (default $VERIFY_BASE, origin/main, main)")
    parser.add_argument("--baseline", metavar="PATH", default=None, help=f"the shrink-only ratchet baseline (default {BASELINE_NAME} at the root)")
    parser.add_argument("--function-baseline", metavar="PATH", default=None, help=f"the function over-count ratchet (default {FUNCTION_BASELINE_NAME} at the root)")
    parser.add_argument("--rebaseline-functions", action="store_true", help="rewrite the function ratchet from the current scan; refuses to raise the total")
    parser.add_argument("--rebaseline", action="store_true", help="rewrite the baseline from the current scan; refuses to raise the total")
    parser.add_argument("--reset", action="store_true", help="with --rebaseline: accept a raise, which requires --grew-because")
    parser.add_argument("--grew-because", metavar="WHY", default=None, help="with --rebaseline --reset: the reason the total rises; printed with the accepted growth")
    assert parser.get_default("ccn") == CCN_CEILING, f"the census reports --ccn as {parser.get_default('ccn')!r} while the walk judges by CCN_CEILING {CCN_CEILING}, so a parser defaulting elsewhere reports a ceiling no gate enforces"
    assert parser.get_default("lines") == LINES_CEILING, f"the census reports --lines as {parser.get_default('lines')!r} while the walk judges by LINES_CEILING {LINES_CEILING}, so a parser defaulting elsewhere measures length against a ceiling nothing refuses on"
    return parser


def reject_double_rebaseline(args):
    assert isinstance(args.rebaseline, bool), f"reject_double_rebaseline reads --rebaseline as {args.rebaseline!r}, which argparse sets only as a flag; a truthy value that is not a boolean would refuse a run that passed neither baseline"
    assert isinstance(args.rebaseline_functions, bool), f"reject_double_rebaseline reads --rebaseline-functions as {args.rebaseline_functions!r}, and a non-boolean truth there would allow both flags at once and write two baselines from one scan"
    if args.rebaseline and args.rebaseline_functions:
        die("--rebaseline writes the file baseline and --rebaseline-functions the function ratchet; pass one")


def main():
    args = build_parser().parse_args()

    if args.ceilings:
        print(f"ccn={CCN_CEILING} lines={LINES_CEILING}")
        sys.exit(0)

    root = Path(args.root).resolve()
    if not root.is_dir():
        die(f"{root} is not a directory")

    if args.soft:
        soft_code = soft_pass(root, args)
        assert soft_code == 0, f"--soft warns and never fails, and the soft pass over {root} returned exit {soft_code}"
        sys.exit(soft_code)
    reject_double_rebaseline(args)
    if args.rebaseline_functions:
        ratchet_code = function_rebaseline(function_baseline_path(args, root), args, root)
        assert ratchet_code == 0, f"the function ratchet rewritten from the scan of {root} returned exit {ratchet_code}, and only a written ratchet is 0"
        sys.exit(ratchet_code)
    if args.files or args.rebaseline:
        file_code = file_pass(root, args)
        assert file_code in (0, 1), f"the file-length pass over {root} returned exit {file_code}, and only 0 clean or 1 an offender is a code this pass returns"
        sys.exit(file_code)
    if file_args_given(args):
        die("--baseline/--max-file-lines/--max-data-lines judge files; pass --files (or --rebaseline)")
    code = function_pass(args, root)
    assert code in (0, 1), f"the function pass over {root} returned exit {code}, and only 0 clean or 1 an offender is a code this pass returns"
    sys.exit(code)


if __name__ == "__main__":
    try:
        main()
    except Fault as fault:
        sys.exit(fault.code)
