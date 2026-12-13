"""The file-length scan: which files are judged, and at what ceiling.

FILE LENGTH (--files, issue #657). The same walk that feeds the
function census also judges whole files: `.mjs .cjs .js .ts .mts .sh .py .awk
.tpl` at a 300-line ceiling, JSON data at 400 (package-lock.json and the
complexity baseline are excluded by name — generated, never edited), plus the
extensionless scripts under `.githooks/`, which a suffix walk would miss.
Lines are physical (count of `splitlines`); no lexical reading at all — a
file's length is text.
"""

import os
from pathlib import Path, PurePosixPath

from ccnscanlib.baseline import BASELINE_NAME
from ccnscanlib.common import die
from ccnscanlib.walk import walk_skip

FILE_LINES_CEILING = 300
DATA_LINES_CEILING = 400
FILE_CODE_SUFFIXES = (".mjs", ".cjs", ".js", ".ts", ".mts", ".sh", ".py", ".awk", ".tpl")
EXCLUDED_DATA_NAMES = frozenset({"package-lock.json", ".complexity-baseline.json", ".zanity-baseline.json"})


def file_kind(rel, file_ceiling, data_ceiling):
    assert isinstance(rel, str), f"file_kind was asked to judge {type(rel).__name__} instead of a path relative to the tree; the suffix rules and the .githooks/ rule both read it as text"
    path = PurePosixPath(rel)
    if path.suffix == "":
        if rel.startswith(".githooks/"):
            judged = ("code", file_ceiling)
        else:
            judged = None
    elif path.suffix in FILE_CODE_SUFFIXES:
        judged = ("code", file_ceiling)
    elif path.suffix == ".json" and path.name not in EXCLUDED_DATA_NAMES:
        judged = ("data", data_ceiling)
    else:
        judged = None
    assert judged is None or judged[0] in ("code", "data"), f"{rel} was judged as {judged!r}; filepass writes this kind into the report and file_violations reads its ceiling out of it, and a kind outside code and data has no rule to be measured by"
    return judged


def file_targets(root, file_ceiling, data_ceiling):
    out = []
    skip = walk_skip(root)
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        dirnames[:] = sorted(name for name in dirnames if not skip(rel_dir, name))
        for name in sorted(filenames):
            rel = name if rel_dir == "." else f"{rel_dir}/{name}"
            if file_kind(rel, file_ceiling, data_ceiling) is not None:
                out.append(rel)
    assert all(not rel.startswith("/") for rel in out), f"the file-length walk of {root} offered {next(rel for rel in out if rel.startswith('/'))} as an absolute path; file_records rebuilds it as root / rel, which would discard the root and judge a file outside the tree"
    assert len(set(out)) == len(out), f"the file-length walk of {root} offered {len(out)} paths naming {len(set(out))} files; a file judged twice is refused twice on two different lengths"
    return out


def file_records(root, file_ceiling, data_ceiling):
    records = []
    for rel in file_targets(root, file_ceiling, data_ceiling):
        try:
            text = (root / rel).read_text(errors="strict")
        except (OSError, UnicodeDecodeError, ValueError) as error:
            die(f"{rel}: the file cannot be read ({error})")
        kind, ceiling = file_kind(rel, file_ceiling, data_ceiling)
        records.append({"path": rel, "kind": kind, "lines": len(text.splitlines()), "ceiling": ceiling, "recorded": None})
    assert all(record["kind"] is not None for record in records), f"the file-length pass read {sum(1 for record in records if record['kind'] is None)} files file_targets did not judge; a record with no kind carries no ceiling, so the ratchet compares its length against None"
    assert all(record["ceiling"] in (file_ceiling, data_ceiling) for record in records), f"the file-length pass over {root} judged a record against a ceiling this call never set; the report prints that ceiling as the rule the file was measured by"
    return records


def file_ceilings(args):
    assert args.max_file_lines is None or isinstance(args.max_file_lines, int), f"file_ceilings would judge code files against {args.max_file_lines!r}, which is neither an integer ceiling nor None; a non-integer compares a line count against text and reads every file as over"
    assert args.max_data_lines is None or isinstance(args.max_data_lines, int), f"file_ceilings would judge data files against {args.max_data_lines!r}, which is neither an integer ceiling nor None; a non-integer compares a line count against text and reads every file as over"
    file_ceiling = FILE_LINES_CEILING if args.max_file_lines is None else args.max_file_lines
    data_ceiling = DATA_LINES_CEILING if args.max_data_lines is None else args.max_data_lines
    return file_ceiling, data_ceiling
