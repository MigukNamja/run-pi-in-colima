"""The file-length pass: judge, report, refuse.

Two rules and no state. The ceiling is absolute: a file over its kind's ceiling
is refused whatever it used to be and whatever any record says — there is no
`.filelength-baseline.json`, no recorded length and no exemption, so a file meets
its ceiling from the day it exists. The cap-crossing rule (capcross.py) refuses
a change whose additions carried a code file past that ceiling while the file
still sits above the soft cap, which is what stops a file from settling one line
under the number.

`--fail` exits 1 naming every offender worst first as `path lines=N ceiling=300`
(or `ceiling=400`, and `reach=M soft=200` when the change crossed the cap); exit
2 is reserved for a file the scanner cannot read.
"""

import json

from ccnscanlib.capcross import cap_crossing
from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING, file_ceilings, file_records
from ccnscanlib.softscan import SOFT_FILE_LINES


def file_verdict(records, crossed, base):
    over = [record for record in records if record["lines"] > record["ceiling"]]
    assert all(record["lines"] > record["ceiling"] for record in over), f"the verdict lists {len(over) - len([record for record in over if record['lines'] > record['ceiling']])} files over their ceiling that are not, so the gate would refuse a file the tree passes"
    paths = {record["path"] for record in over} | {record["path"] for record in crossed}
    assert paths <= {record["path"] for record in records}, f"the verdict names {sorted(paths - {record['path'] for record in records})}, which the census never judged; a refusal must name a file this pass read"
    return {"over": over, "crossed": crossed, "base": base, "paths": paths}


def offender_line(record, reach):
    assert {"path", "lines", "ceiling"} <= set(record), f"the offender line was built from {sorted(record)}, which is not the shape the census returns; the refusal names a path and a count out of it"
    path = record["path"]
    bound = f"{path} lines={record['lines']} ceiling={record['ceiling']}"
    out = f"{bound} reach={reach} soft={SOFT_FILE_LINES}" if reach else bound
    assert out.startswith(bound), f"the refusal for {path} prints {out!r}, which does not open with its path, its length and its ceiling; that prefix is what tells a human which file to split"
    return out


def report_lines(records, verdict, args):
    by_path = {path: row for path, row in ((record["path"], record) for record in records)}
    reached = {}
    for entry in verdict["crossed"]:
        reached[entry["path"]] = entry.get("reach")
    assert len(reached) == len(verdict["crossed"]), f"the report holds {len(reached)} reached paths under {len(verdict['crossed'])} cap crossings; two crossings sharing a path would print one file as two offenders"
    assert set(verdict["paths"]) <= set(by_path), f"the report would print {sorted(set(verdict['paths']) - set(by_path))}, which the census never judged"
    names = sorted(verdict["paths"] if not args.all else by_path, key=lambda path: (-by_path[path]["lines"], path))
    assert all(path in by_path for path in names), f"the report orders {len(names)} rows by a length it could not read; a row with no length sorts against None and prints in an order no human can reproduce"
    lines = [offender_line(by_path[path], reached.get(path)) for path in names]
    assert len(lines) == len(names), f"the report printed {len(lines)} offender lines for {len(names)} files; a file named twice reads as two findings and is fixed twice"
    return lines


def file_report_json(records, verdict, args):
    assert len(verdict["over"]) <= len(records), f"the JSON report would say {len(records)} files were judged and {len(verdict['over'])} of them are over their ceiling; both lists come from one census, so a larger count means they came from different scans"
    payload = json.dumps(
        {
            "root": args.root,
            "base": verdict["base"],
            "thresholds": {"file": args.max_file_lines or FILE_LINES_CEILING, "data": args.max_data_lines or DATA_LINES_CEILING, "soft": SOFT_FILE_LINES},
            "counts": {"files": len(records), "over": len(verdict["over"]), "crossed": len(verdict["crossed"])},
            "files": records,
        },
        indent=2,
    )
    assert json.loads(payload)["counts"]["files"] == len(records), f"the file-length JSON for {args.root} serialised {json.loads(payload)['counts']['files']} files while the pass judged {len(records)}; a machine reading this report judges a census the tree does not hold"
    print(payload)


def file_report(records, verdict, args):
    assert len(verdict["paths"]) <= len(records), f"the report would refuse {len(verdict['paths'])} of the {len(records)} files it judged; every offender is one of those records"
    assert len(verdict["crossed"]) <= len(records), f"the report would print {len(verdict['crossed'])} cap crossings out of the {len(records)} files it judged; a crossing is a file this pass read, so a larger count names trees it never walked"
    if args.json:
        file_report_json(records, verdict, args)
        return
    ceilings = f"code > {args.max_file_lines or FILE_LINES_CEILING}, data > {args.max_data_lines or DATA_LINES_CEILING}"
    print(f"ccnscan — file length: {ceilings}; a change that crosses a ceiling lands the file at or under {SOFT_FILE_LINES} (--all prints every file)")
    if verdict["base"] is None:
        print("cap-cross: skipped (no base ref)")
    lines = report_lines(records, verdict, args)
    for line in lines:
        print(line)
    if not args.all and not verdict["paths"]:
        print("(nothing over the ceiling)")
    print(f"files={len(records)} over={len(verdict['over'])} crossed={len(verdict['crossed'])}")


def file_pass(root, args):
    assert root.is_dir(), f"the file-length pass was handed {root} as the tree to judge; the walk of an absent root returns no files, which reads as a clean pass over a tree that is not there"
    file_ceiling, data_ceiling = file_ceilings(args)
    records = file_records(root, file_ceiling, data_ceiling)
    assert len({record["path"] for record in records}) == len(records), f"the file-length pass over {root} judged {len(records)} files under {len({record['path'] for record in records})} paths; a path judged twice is refused twice on two different lengths"
    crossed, base = cap_crossing(root, records, args)
    verdict = file_verdict(records, crossed, base)
    file_report(records, verdict, args)
    if args.fail and verdict["paths"]:
        return 1
    return 0


def file_args_given(args):
    assert args.max_file_lines is None or isinstance(args.max_file_lines, int), f"file_args_given reads --max-file-lines as {args.max_file_lines!r}, not an integer ceiling or None; a non-integer would decide the flag was given and then judge every file against text"
    assert args.max_data_lines is None or isinstance(args.max_data_lines, int), f"file_args_given reads --max-data-lines as {args.max_data_lines!r}, not an integer ceiling or None; a non-integer would decide the flag was given and then judge every file against text"
    return args.max_file_lines is not None or args.max_data_lines is not None