import sys

from prefixscanlib.baseline import main_entries
from prefixscanlib.walk import entry_key


def judge(root, items, entries, baseline_path):
    keys = {entry_key(item) for item in items}
    held = set(entries or [])
    problems = []
    for item in items:
        if entry_key(item) not in held:
            hint = "a human-only path, so a human records it in the baseline" if item["humanOnly"] else "group the files, never baseline them"
            problems.append(f"new violation: {entry_key(item)} is not in the baseline — {hint}")
    for stale in sorted(held - keys):
        problems.append(f"stale baseline entry: {stale} no longer violates — remove it in this commit")
    before = main_entries(root, baseline_path)
    if before is None:
        print("note: the added-entry check was skipped — no baseline on main to compare against", file=sys.stderr)
    else:
        for added in sorted(held - set(before)):
            problems.append(f"added baseline entry: {added} is not in the baseline on main — the ratchet only shrinks")
    return problems
