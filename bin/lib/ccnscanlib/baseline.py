"""The two shrink-only ratchets' persistence: load, write, and the raise
refusals they share (ADR-0059 decision 4, ADR-0061).

A baseline is one JSON object — `{"total": N}` plus optional `path: lines`
entries — and both ratchets refuse a raise: `--rebaseline` (file lengths)
without the explicit `--reset --grew-because "<why>"` pair exits 2 and prints
every entry it would raise, and a missing baseline is not a raise from
nothing. Entries an entry's file dropped (reached the ceiling, or gone) are
reported by the rebaseline that removed them.
"""

import json

from ccnscanlib.common import die

BASELINE_NAME = ".filelength-baseline.json"
FUNCTION_BASELINE_NAME = ".functionlength-baseline.json"


def check_total(path, data):
    total = data.get("total")
    if not isinstance(total, int) or isinstance(total, bool):
        die(f"{path}: the baseline's total must be an integer")
    return total


def baseline_entries(path, data):
    entries = {}
    for name, lines in data.items():
        if name == "total":
            continue
        if not isinstance(lines, int) or isinstance(lines, bool):
            die(f"{path}: the entry for {name} must be an integer line count")
        entries[name] = lines
    return entries


def load_baseline(path):
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as error:
        die(f"{path}: the baseline cannot be read ({error})")
    try:
        data = json.loads(raw)
    except ValueError as error:
        die(f"{path}: the baseline is unparsable ({error})")
    if not isinstance(data, dict):
        die(f"{path}: the baseline must be a JSON object holding {{path: lines}} plus an integer total")
    return {"total": check_total(path, data), "entries": baseline_entries(path, data)}


def write_baseline(baseline_path, total, entries):
    payload = {"total": total}
    payload.update(entries)
    try:
        baseline_path.write_text(json.dumps(payload, indent=2) + "\n")
    except OSError as error:
        die(f"{baseline_path}: the baseline cannot be written ({error})")


def dropped_entries(previous, entries):
    old = previous["entries"] if previous else {}
    return [name for name in old if name not in entries]


def rebaseline_refusal(baseline_path, previous, total):
    if previous is None:
        return (
            f"--rebaseline refuses: {baseline_path} is missing, so there is no prior total to hold this scan against — writing {total} "
            "would establish the ratchet from nothing, and deleting the baseline is not a way to raise it (ADR-0059 decision 4). "
            'If the baseline is genuinely new, or was lost and is being re-established deliberately: --rebaseline --reset --grew-because "<why>"'
        )
    return (
        f"--rebaseline refuses: the total would rise from {previous['total']} to {total} — the ratchet is shrink-only, and a rebaseline can only lower it (ADR-0059 decision 4). "
        "A deliberate raise is explicit and explained: --rebaseline --reset "
        '--grew-because "<what grew and why>" — it prints the growth it accepts'
    )


def rebaseline_reset_note(previous, entries, total, reason):
    before = "(no baseline)" if previous is None else previous["total"]
    print(f"reset: the total rises from {before} to {total} — reason: {reason}")
    old = previous["entries"] if previous else {}
    grown = sorted(((entries[p] - old.get(p, 0), p) for p in entries if entries[p] > old.get(p, 0)), reverse=True)
    for delta, path in grown[:10]:
        print(f"  {path}: {old.get(path, 0)} → {entries[path]} (+{delta})")
    if len(grown) > 10:
        print(f"  (+{len(grown) - 10} more raised entries)")


def accept_raise(baseline_path, previous, entries, total, args):
    if not args.reset:
        die(rebaseline_refusal(baseline_path, previous, total))
    reason = (args.grew_because or "").strip()
    if not reason:
        die('--reset needs --grew-because "<what grew and why>" — an unexplained raise is the reset hole this pair closes (ADR-0059 decision 4)')
    rebaseline_reset_note(previous, entries, total, reason)
