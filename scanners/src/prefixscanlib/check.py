import sys

from prefixscanlib.baseline import main_entries
from prefixscanlib.walk import entry_key


def judge(root, items, entries, baseline_path):
    assert isinstance(items, list), f"judge decides every prefix scan_tree found under {root} and a {type(items).__name__} carries none of them"
    keys = {entry_key(item) for item in items}
    assert len(keys) <= len(items), f"the {len(items)} violations judge decides are {len(keys)} distinct prefixes, and a prefix repeated would be reported as two new violations against a baseline holding one entry"
    held = set(entries or [])
    problems = []
    for item in items:
        key = entry_key(item)
        if key not in held:
            hint = "a human-only path, so a human records it in the baseline" if item["humanOnly"] else "group the files, never baseline them"
            problems.append(f"new violation: {key} is not in the baseline — {hint}")
    for stale in sorted(held - keys):
        problems.append(f"stale baseline entry: {stale} no longer violates — remove it in this commit")
    before = main_entries(root, baseline_path)
    if before is None:
        print("note: the added-entry check was skipped — no baseline on main to compare against", file=sys.stderr)
    else:
        for added in sorted(held - set(before)):
            problems.append(f"added baseline entry: {added} is not in the baseline on main — the ratchet only shrinks")
    return problems
