"""The two shrink-only ratchets' persistence: load, write, and the raise
refusals they share.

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
    assert isinstance(data, dict), f"check_total read the ratchet's total out of the {type(data).__name__} that json.loads() gave {path}, and a baseline holding a list or a bare number has no total to hold the scan against"
    total = data.get("total")
    if not isinstance(total, int) or isinstance(total, bool):
        die(f"{path}: the baseline's total must be an integer")
    assert total >= 0, f"the ratchet at {path} holds a total of {total} and a negative one is a hand-edited baseline no scan can reach, so the run would read every file it walked as a raise it must refuse"
    return total


def baseline_entries(path, data):
    assert isinstance(data, dict), f"baseline_entries read the {type(data).__name__} that json.loads() gave {path} as a baseline holding {{path: lines}} plus a total"
    entries = {}
    for name, lines in data.items():
        if name == "total":
            continue
        if not isinstance(lines, int) or isinstance(lines, bool):
            die(f"{path}: the entry for {name} must be an integer line count")
        entries[name] = lines
    assert all(count >= 1 for count in entries.values()), f"the {len(entries)} entries read out of {path} hold {[name for name, count in entries.items() if count < 1]} as line counts, and an entry a file never rose to holds that file to a number no scan measured"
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
    loaded = {"total": check_total(path, data), "entries": baseline_entries(path, data)}
    assert loaded["total"] == data["total"], f"the baseline at {path} holds a total of {data['total']} and loaded {loaded['total']}, and a load that moves the number the ceiling compares against makes every ratchet check answer a different question than the file asks"
    assert set(loaded["entries"]) == set(data) - {"total"}, f"the baseline at {path} loaded {len(loaded['entries'])} entries out of the {len(data)} keys the file holds minus its total, and an entry dropped on the way in reads as a file the ratchet no longer holds"
    return loaded


def write_baseline(baseline_path, total, entries):
    assert isinstance(entries, dict), f"write_baseline was asked for the {len(entries)} entries of the ratchet at {baseline_path} as a {type(entries).__name__}, and it merges them over the total it writes, which needs one line count per path"
    assert all(isinstance(count, int) and not isinstance(count, bool) for count in entries.values()), f"the ratchet at {baseline_path} would be written with a line count that is not a plain integer, and the next run reads it back and refuses the whole baseline"
    payload = {"total": total}
    payload.update(entries)
    assert len(payload) == len(entries) + 1, f"the ratchet written to {baseline_path} holds {len(payload)} keys for the {len(entries)} entries plus the total, and a key lost in the write reads as a dropped entry whose file is held to nothing"
    try:
        baseline_path.write_text(json.dumps(payload, indent=2) + "\n")
    except OSError as error:
        die(f"{baseline_path}: the baseline cannot be written ({error})")


def dropped_entries(previous, entries):
    assert isinstance(previous, (dict, type(None))), f"dropped_entries read {type(previous).__name__} as the baseline before the rebaseline, and it is either the loaded baseline or the absence of one"
    old = previous["entries"] if previous else {}
    dropped = [name for name in old if name not in entries]
    assert all(name not in entries for name in dropped), f"dropped_entries reported {[name for name in dropped if name in entries]} as gone while the {len(entries)} entries it compared against still hold them, and a file reported dropped is raised out of the ratchet"
    return dropped


def rebaseline_refusal(baseline_path, previous, total):
    if previous is None:
        text = (
            f"--rebaseline refuses: {baseline_path} is missing, so there is no prior total to hold this scan against — writing {total} "
            "would establish the ratchet from nothing, and deleting the baseline is not a way to raise it. "
            'If the baseline is genuinely new, or was lost and is being re-established deliberately: --rebaseline --reset --grew-because "<why>"'
        )
    else:
        text = (
            f"--rebaseline refuses: the total would rise from {previous['total']} to {total} — the ratchet is shrink-only, and a rebaseline can only lower it. "
            "A deliberate raise is explicit and explained: --rebaseline --reset "
            '--grew-because "<what grew and why>" — it prints the growth it accepts'
        )
    assert previous is None or str(previous["total"]) in text, f"the refusal for {baseline_path} reads {text!r} and never names the {previous and previous['total']} it refuses to rise past, so a human cannot see how far the ratchet would move"
    assert str(total) in text, f"the refusal for {baseline_path} reads {text!r} and never names the {total} it refuses, so a human cannot see what the scan would have raised the total to"
    return text


def rebaseline_reset_note(previous, entries, total, reason):
    assert reason, f"the reset note prints the reason {reason!r} beside the total rising to {total}, and a blank reason is the reset hole the --grew-because pair exists to close"
    before = "(no baseline)" if previous is None else previous["total"]
    print(f"reset: the total rises from {before} to {total} — reason: {reason}")
    old = previous["entries"] if previous else {}
    grown = sorted(((entries[p] - old.get(p, 0), p) for p in entries if entries[p] > old.get(p, 0)), reverse=True)
    assert len(grown) <= len(entries), f"the reset note for the ratchet lists {len(grown)} raised entries out of the {len(entries)} it holds, and a note that lists more than the scan found reports growth the run never measured"
    for delta, path in grown[:10]:
        print(f"  {path}: {old.get(path, 0)} → {entries[path]} (+{delta})")
    if len(grown) > 10:
        print(f"  (+{len(grown) - 10} more raised entries)")


def accept_raise(baseline_path, ratchet, args):
    previous, entries, total = ratchet
    assert isinstance(ratchet, tuple) and len(ratchet) == 3, f"the raise over {baseline_path} was handed the ratchet {ratchet!r}, which is not the (previous, entries, total) triple a rebaseline reads, and a shorter one refuses on no recorded total"
    assert isinstance(total, int) and not isinstance(total, bool), f"accept_raise was asked to write the ratchet at {baseline_path} to a total of {total!r}, and a total that is not a plain integer is stored as one and compared as a line count from there on"
    assert "total" not in entries, f"accept_raise hands {sorted(entries)} on to write_baseline, which merges them over the total it was given, and an entry named total overwrites the ratchet's total with one file's line count"
    if not args.reset:
        die(rebaseline_refusal(baseline_path, previous, total))
    reason = (args.grew_because or "").strip()
    if not reason:
        die('--reset needs --grew-because "<what grew and why>" — an unexplained raise is the reset hole this pair closes')
    rebaseline_reset_note(previous, entries, total, reason)
