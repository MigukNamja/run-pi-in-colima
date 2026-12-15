"""The file-length pass: judge, report, rebaseline, refuse.

A file over its kind's ceiling with no baseline entry is refused absolutely; a
file recorded in `.filelength-baseline.json` is refused only for growing past
its recorded length (the shrink-only ratchet: entries
are written by `--rebaseline`, a rebaseline refuses to raise the recorded
total without the explicit `--reset --grew-because "<why>"` pair, which prints
every entry it raises, and an entry is dropped when its file reaches the
ceiling or is deleted). `--fail` exits 1 naming an offender
`path lines=N ceiling=300` (or `ceiling=400`, or `recorded=N`); exit 2 is
reserved for a missing, unparsable or stale baseline and an unreadable file.
"""

import json
from pathlib import Path

from ccnscanlib.baseline import BASELINE_NAME, accept_raise, dropped_entries, load_baseline, write_baseline
from ccnscanlib.common import die
from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING, file_ceilings, file_records


def file_baseline(baseline_path, records):
    assert len({record["path"] for record in records}) == len(records), f"the file-length census for {baseline_path} holds {len(records)} records under {len({record['path'] for record in records})} paths; the ratchet is keyed by path, so two files sharing one would be judged by each other's recorded length"
    previous = load_baseline(baseline_path)
    if previous is None:
        die(f"{baseline_path}: the baseline is missing — the shrink-only ratchet has no state to judge against; --rebaseline writes it")
    present = {record["path"] for record in records}
    stale = sorted(path for path in previous["entries"] if path not in present)
    if stale:
        die(f"{baseline_path}: a stale entry for {stale[0]} — the path is no longer in the judged set, and a stale entry is refused, never ignored (--rebaseline drops it)")
    for record in records:
        record["recorded"] = previous["entries"].get(record["path"])
    assert all(record["recorded"] is None or record["recorded"] > 0 for record in records), f"{baseline_path} records a length of {next(record['recorded'] for record in records if record['recorded'] is not None and record['recorded'] <= 0)} for a file this scan judged; a recorded length at or below zero refuses that file however small it is"
    return previous


def file_violations(records):
    assert all({"path", "lines", "ceiling", "recorded"} <= set(record) for record in records), f"the ratchet judged {len(records)} records that do not carry a path, a length, a ceiling and their recorded length; a record missing one is judged against None and read as an offender"
    out = []
    for record in records:
        if record["recorded"] is not None:
            if record["lines"] > record["recorded"]:
                out.append(record)
        elif record["lines"] > record["ceiling"]:
            out.append(record)
    assert all(record["lines"] > (record["recorded"] if record["recorded"] is not None else record["ceiling"]) for record in out), f"the file-length ratchet lists {len(out)} offenders, one of which is not over the threshold it was judged against; a file the pass refuses cannot be checked against the tree by whoever reads the report"
    return out


def file_line(record):
    assert {"path", "lines", "recorded", "ceiling"} <= set(record), f"the offender line was built from {sorted(record)}, which is not the record file_violations returns; the launcher's refusal names a path and a count out of it"
    if record["recorded"] is not None:
        out = f"{record['path']} lines={record['lines']} recorded={record['recorded']}"
    else:
        out = f"{record['path']} lines={record['lines']} ceiling={record['ceiling']}"
    assert out.startswith(f"{record['path']} lines={record['lines']}"), f"the refusal for {record['path']} prints {out!r}, which does not open with its path and length; the ratchet's message is what tells a human which file grew"
    return out


def file_report_json(records, over, baselined, args):
    assert len(over) <= len(records), f"the JSON report would say {len(records)} files were judged and {len(over)} of them are over the ceiling; over is drawn from the same census, so a larger count means the two lists came from different scans"
    payload = json.dumps(
        {
            "root": args.root,
            "thresholds": {"file": args.max_file_lines or FILE_LINES_CEILING, "data": args.max_data_lines or DATA_LINES_CEILING},
            "counts": {"files": len(records), "over": len(over), "baselined": baselined},
            "files": records,
        },
        indent=2,
    )
    assert json.loads(payload)["counts"]["files"] == len(records), f"the file-length JSON for {args.root} serialised {json.loads(payload)['counts']['files']} files while the pass judged {len(records)}; a machine reading this report judges against a census the tree does not hold"
    print(payload)


def shown_records(records, over, violations, args):
    if args.all:
        shown = list(records)
    else:
        flagged = {record["path"]: record for record in over}
        for record in violations:
            flagged.setdefault(record["path"], record)
        shown = [flagged[path] for path in sorted(flagged, key=lambda path: (-flagged[path]["lines"], path))]
    assert len(shown) <= len(records), f"the report prints {len(shown)} files while the census judged {len(records)}; a row for a file the pass never read cannot be checked against the tree"
    assert len({record["path"] for record in shown}) == len(shown), f"the report prints {len(shown)} rows naming {len({record['path'] for record in shown})} files; a file listed twice reads as two offenders and is fixed twice"
    return shown


def over_ceiling(records):
    assert isinstance(records, (list, tuple)), f"the census of {records!r} was asked which of its files are over the ceiling, and a {type(records).__name__} holds no records to judge"
    over = [record for record in records if record["lines"] > record["ceiling"]]
    assert all(record["lines"] > record["ceiling"] for record in over), f"the census reported {len(over) - len([record for record in over if record['lines'] > record['ceiling']])} file(s) over the ceiling that are not, so the report prints a file the gate allows"
    return over


def file_report(records, violations, baselined, args):
    over = over_ceiling(records)
    assert len(violations) <= len(records), f"the report would print {len(violations)} violations out of the {len(records)} files it judged; every violation is one of those records, so a larger count means the lists came from different scans"
    assert baselined <= len(records), f"the report would say {baselined} of its {len(records)} judged files are baselined; more recorded entries than judged files means the baseline holds paths this scan never read"
    if args.json:
        file_report_json(records, over, baselined, args)
        return
    print(f"ccnscan — file length: code > {args.max_file_lines or FILE_LINES_CEILING}, data > {args.max_data_lines or DATA_LINES_CEILING}; {len(records)} files judged (--all prints every file)")
    shown = shown_records(records, over, violations, args)
    for record in shown:
        print(file_line(record))
    if not shown:
        print("(nothing over the ceiling)")
    print(f"files={len(records)} over={len(over)} baselined={baselined}")


def file_rebaseline(baseline_path, records, args):
    previous = load_baseline(baseline_path)
    sized = sorted((record["path"], record["lines"]) for record in records if record["lines"] > record["ceiling"])
    total = sum(lines for _, lines in sized)
    entries = dict(sized)
    scanned = {record["path"] for record in records}
    assert scanned >= set(entries), f"the ratchet rewritten at {baseline_path} records {len(set(entries) - scanned)} paths this scan never judged; the next run reads each of them as stale and refuses"
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, (previous, entries, total), args)
    write_baseline(baseline_path, total, entries)
    assert total == sum(entries.values()), f"the ratchet written at {baseline_path} totals {total} lines over {len(entries)} entries whose lengths add to {sum(entries.values())}; the shrink-only ratchet judges every later growth against that total"
    dropped = dropped_entries(previous, entries)
    print(f"baseline written: {baseline_path} ({len(entries)} entries, total={total})")
    if dropped:
        print(f"dropped (at or under the ceiling now, or gone): {', '.join(dropped)}")
    print(f"files={len(records)} over={len(sized)} baselined={len(entries)}")
    return 0


def file_pass(root, args):
    assert root.is_dir(), f"the file-length pass was handed {root} as the tree to judge; the walk of an absent root returns no files, which reads as a clean pass over a tree that is not there"
    file_ceiling, data_ceiling = file_ceilings(args)
    baseline_path = Path(args.baseline) if args.baseline else root / BASELINE_NAME
    records = file_records(root, file_ceiling, data_ceiling)
    assert len({record["path"] for record in records}) == len(records), f"the file-length pass over {root} judged {len(records)} files under {len({record['path'] for record in records})} paths; a path judged twice is refused twice on two different lengths"
    if args.rebaseline:
        return file_rebaseline(baseline_path, records, args)
    previous = file_baseline(baseline_path, records)
    violations = file_violations(records)
    file_report(records, violations, len(previous["entries"]), args)
    if args.fail and violations:
        return 1
    return 0


def file_args_given(args):
    assert args.baseline is None or isinstance(args.baseline, str), f"file_args_given reads --baseline as {args.baseline!r}; argparse hands this predicate a path or None, and a truthy non-path would be refused as a file-judging flag by a run that passed none"
    assert args.max_file_lines is None or isinstance(args.max_file_lines, int), f"file_args_given reads --max-file-lines as {args.max_file_lines!r}, not an integer ceiling or None; a non-integer would decide the flag was given and then judge every file against text"
    return args.baseline is not None or args.max_file_lines is not None or args.max_data_lines is not None
