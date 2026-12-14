#!/usr/bin/env python3
"""Census of the `source` lines resolve_source cannot resolve (#2068).

Runs the scanner's own SOURCE_RE, strip_lines, assignment_dirs and
resolve_source over the tree's modules and prints one JSON object on stdout:
`unresolved` (every source line the resolver answers None for, with the
module and the raw token), `source_targets` (per module, the line that
resolved and the module it resolved to), `edges`, and `function_names`.
The pinned list in scanners/test/graphscan-unresolved.test.mjs is judged
against this output, so the census never reimplements the resolver."""

import json
import posixpath
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from graphscanlib.lex import SOURCE_RE
from graphscanlib.resolve import assignment_dirs, resolve_source
from graphscanlib.scan import scan, scan_functions, scan_modules


def unresolved_census(root):
    root = Path(root).resolve()
    result = scan(root)
    modules, rel_to_module = scan_modules(root)
    scan_functions(modules)
    unresolved = []
    source_targets = {}
    for name, meta in sorted(modules.items()):
        path = meta["path"]
        var_dirs = assignment_dirs(posixpath.dirname(path), meta["stripped"])
        rows = {}
        for lineno, line in meta["stripped"]:
            m = SOURCE_RE.match(line)
            if not m:
                continue
            key = f"{path}:{lineno}"
            target = resolve_source(m.group(1), rel_to_module, var_dirs, lineno)
            if target is None:
                unresolved.append({"line": key, "module": name, "token": m.group(1)})
            else:
                rows[key] = target
        source_targets[name] = rows
    return {
        "unresolved": unresolved,
        "source_targets": source_targets,
        "edges": result["edges"],
        "function_names": {name: meta["function_names"] for name, meta in modules.items()},
    }


if __name__ == "__main__":
    print(json.dumps(unresolved_census(sys.argv[1] if len(sys.argv) > 1 else "."), indent=1, sort_keys=True))