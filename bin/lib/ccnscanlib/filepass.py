"""The file-length pass: judge, report, rebaseline, refuse.

A file over its kind's ceiling with no baseline entry is refused absolutely; a
file recorded in `.filelength-baseline.json` is refused only for growing past
its recorded length (the shrink-only ratchet: entries
are written by `--rebaseline`, a rebaseline refuses to raise the recorded
total without the explicit `--reset --grew-because "<why>"` pair, which prints
every entry it raises, and an entry is dropped when its file reaches the
ceiling or is deleted). `--fail` exits 1 naming an offender
`path lines=N ceiling=150` (or `ceiling=400`, or `recorded=N`); exit 2 is
reserved for a missing, unparsable or stale baseline and an unreadable file.
"""

import json
from pathlib import Path

from ccnscanlib.baseline import BASELINE_NAME, accept_raise, dropped_entries, load_baseline, write_baseline
from ccnscanlib.common import die
from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING, file_ceilings, file_records


def file_baseline(baseline_path, records):
    previous = load_baseline(baseline_path)
    if previous is None:
        die(f"{baseline_path}: the baseline is missing — the shrink-only ratchet has no state to judge against; --rebaseline writes it")
    present = {record["path"] for record in records}
    stale = sorted(path for path in previous["entries"] if path not in present)
    if stale:
        die(f"{baseline_path}: a stale entry for {stale[0]} — the path is no longer in the judged set, and a stale entry is refused, never ignored (--rebaseline drops it)")
    for record in records:
        record["recorded"] = previous["entries"].get(record["path"])
    return previous


def file_violations(records):
    out = []
    for record in records:
        if record["recorded"] is not None:
            if record["lines"] > record["recorded"]:
                out.append(record)
        elif record["lines"] > record["ceiling"]:
            out.append(record)
    return out


def file_line(record):
    if record["recorded"] is not None:
        return f"{record['path']} lines={record['lines']} recorded={record['recorded']}"
    return f"{record['path']} lines={record['lines']} ceiling={record['ceiling']}"


def file_report_json(records, over, baselined, args):
    print(
        json.dumps(
            {
                "root": args.root,
                "thresholds": {"file": args.max_file_lines or FILE_LINES_CEILING, "data": args.max_data_lines or DATA_LINES_CEILING},
                "counts": {"files": len(records), "over": len(over), "baselined": baselined},
                "files": records,
            },
            indent=2,
        )
    )


def shown_records(records, over, violations, args):
    if args.all:
        return records
    flagged = {record["path"]: record for record in over}
    for record in violations:
        flagged.setdefault(record["path"], record)
    return [flagged[path] for path in sorted(flagged, key=lambda path: (-flagged[path]["lines"], path))]


def file_report(records, over, violations, baselined, args):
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
    over = [record for record in records if record["lines"] > record["ceiling"]]
    total = sum(record["lines"] for record in over)
    entries = {record["path"]: record["lines"] for record in sorted(over, key=lambda record: record["path"])}
    if previous is None or total > previous["total"]:
        accept_raise(baseline_path, previous, entries, total, args)
    write_baseline(baseline_path, total, entries)
    dropped = dropped_entries(previous, entries)
    print(f"baseline written: {baseline_path} ({len(entries)} entries, total={total})")
    if dropped:
        print(f"dropped (at or under the ceiling now, or gone): {', '.join(dropped)}")
    print(f"files={len(records)} over={len(over)} baselined={len(entries)}")
    return 0


def file_pass(root, args):
    file_ceiling, data_ceiling = file_ceilings(args)
    baseline_path = Path(args.baseline) if args.baseline else root / BASELINE_NAME
    records = file_records(root, file_ceiling, data_ceiling)
    if args.rebaseline:
        return file_rebaseline(baseline_path, records, args)
    previous = file_baseline(baseline_path, records)
    over = [record for record in records if record["lines"] > record["ceiling"]]
    violations = file_violations(records)
    file_report(records, over, violations, len(previous["entries"]), args)
    if args.fail and violations:
        return 1
    return 0


def file_args_given(args):
    return args.baseline is not None or args.max_file_lines is not None or args.max_data_lines is not None
