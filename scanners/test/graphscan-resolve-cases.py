#!/usr/bin/env python3
"""Case harness for the resolver's variable rule (#2068).

Reads one JSON request on stdin — `{"modules": {<path>: [lines…]}, "cases":
[{"line": <path>:<lineno>, "token": …}]}` — and prints
`{"results": {<line>: <module or null>}}`, running the scanner's own
assignment_dirs and resolve_source over it. The cases themselves live in
scanners/test/graphscan-resolve.test.mjs; this file carries no judgement."""

import json
import os
import posixpath
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from graphscanlib.lex import strip_lines
from graphscanlib.resolve import assignment_dirs, resolve_source


def results(request):
    modules = request["modules"]
    rel_to_module = {path: Path(path).stem for path in sorted(modules)}
    var_dirs = {path: assignment_dirs(posixpath.dirname(path), strip_lines("\n".join(lines))) for path, lines in modules.items()}
    out = {}
    for case in request["cases"]:
        path, lineno = case["line"].rsplit(":", 1)
        out[case["line"]] = resolve_source(case["token"], rel_to_module, var_dirs[path], int(lineno))
    return {"results": out}


if __name__ == "__main__":
    print(json.dumps(results(json.load(sys.stdin)), sort_keys=True))