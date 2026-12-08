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
    path = PurePosixPath(rel)
    if path.suffix == "":
        if rel.startswith(".githooks/"):
            return ("code", file_ceiling)
        return None
    if path.suffix in FILE_CODE_SUFFIXES:
        return ("code", file_ceiling)
    if path.suffix == ".json" and path.name not in EXCLUDED_DATA_NAMES:
        return ("data", data_ceiling)
    return None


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
    return records


def file_ceilings(args):
    file_ceiling = FILE_LINES_CEILING if args.max_file_lines is None else args.max_file_lines
    data_ceiling = DATA_LINES_CEILING if args.max_data_lines is None else args.max_data_lines
    return file_ceiling, data_ceiling
