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
    assert set(ech) == set(scan_result["modules"]), f"after registering, {MANIFEST} carries exactly the {len(scan_result['modules'])} modules of the scan and now carries {[name for name in sorted(set(ech) ^ set(scan_result['modules']))]} that it does not — a module the gate cannot find an echelon for is refused, and an entry for a module that is gone is stale"
    assert set(added).isdisjoint(dropped), f"a module is either new to {MANIFEST} or gone from it, never both, and {[name for name in added if name in dropped]} is both — a module registered and dropped in one run would be written to the manifest and missing from it"
    if added or dropped:
        (root / MANIFEST).write_text(json.dumps({"echelons": ech}, indent=2) + "\n")
    return added, dropped
