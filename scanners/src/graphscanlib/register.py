import json

from .echelon import MANIFEST, dependency_range, load_manifest, suggest


def register_modules(root, scan_result):
    ech = load_manifest(root)
    added = {}
    for name in sorted(n for n in scan_result["modules"] if n not in ech):
        lo, hi = dependency_range(scan_result, ech, name)
        ech[name] = added[name] = suggest(lo, hi)
    dropped = sorted(n for n in ech if n not in scan_result["modules"])
    for name in dropped:
        del ech[name]
    if added or dropped:
        (root / MANIFEST).write_text(json.dumps({"echelons": ech}, indent=2) + "\n")
    return added, dropped
