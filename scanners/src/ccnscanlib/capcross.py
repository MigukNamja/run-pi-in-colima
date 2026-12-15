"""The cap-crossing rule: an edit that pushes a file past its ceiling has to bring that file down to the soft cap.

The hard ceiling alone cannot keep a file from hovering just under it. A file
refused at 305 can be trimmed to 295 and committed, and nothing in the tree
remembers the breach — no record, no ratchet, nothing left to refuse the second
commit. So this rule reads the change rather than a record. Its trigger is the
lines a change adds, measured against the file's length at the base ref: when
`length_at_base + lines_added` carries a code file past its ceiling, that file
has to end the change at or under SOFT_FILE_LINES rather than one line under the
ceiling it crossed.

Code files only. JSON data is held to its own ceiling absolutely and has no soft
cap to come down to, so a manifest that grows past 400 is refused by that
ceiling and by nothing else. A file the change never touched cannot trigger the
rule, a new file's own length is its whole history, and a tree with no base ref
leaves the absolute ceiling to decide alone — which still refuses.
"""

from ccnscanlib.softscan import SOFT_FILE_LINES, gitCodeAndOut, resolve_base


def added_by_change(root, base):
    code, out = gitCodeAndOut(root, ["diff", "--numstat", "-z", "--no-renames", base])
    if code != 0:
        return {}
    added = {}
    for record in filter(None, out.split("\0")):
        fields = record.split("\t")
        assert len(fields) == 3, f"git numstat answered {record!r} in {root} against {base}, which is not the added<TAB>deleted<TAB>path triple this reads; a shape it does not carry would read as no additions and let a cap crossing through unjudged"
        count, _, path = fields
        assert path and not path.startswith("/"), f"git numstat listed {path!r} against {base} in {root}, and an empty or absolute path names no file the file-length pass judged"
        added[path] = int(count) if count.isdigit() else 0
    assert all(isinstance(count, int) and count >= 0 for count in added.values()), f"the change against {base} in {root} reported {sorted(count for count in added.values() if not isinstance(count, int) or count < 0)} as additions, and a negative or non-integer reach is not a length a ceiling can be crossed by"
    return added


def length_at_base(root, base, rel):
    assert rel and not rel.startswith("/"), f"the base length was asked for {rel!r} in {root}, and git show resolves a blob against a tree — an empty or absolute path would print another repository's file as this one's history"
    assert isinstance(base, str) and len(base) == 40, f"the base length was asked for {base!r}, which is not a full commit sha; a branch name would resolve to whatever that branch points at now and judge this file against a history that moved under the run"
    code, out = gitCodeAndOut(root, ["show", f"{base}:{rel}"])
    if code != 0:
        return 0
    lines = len(out.splitlines())
    assert code == 0 or lines == 0, f"git show answered {rel} at {base} in {root} with exit {code} and {lines} lines of output, and a failed read that still carries text would put a reach on the page that no commit holds"
    return lines


def cap_crossing(root, records, args):
    assert root.is_dir(), f"the cap-crossing rule was handed {root} as the tree to read a change from, and a git diff of an absent root is empty, which reads as a clean pass over a tree that is not there"
    assert isinstance(records, (list, tuple)), f"the cap-crossing rule was handed {records!r} as the census to judge, and anything but a list of records has no lengths to compare a reach against"
    base, _ = resolve_base(root, args)
    if base is None:
        return [], None
    added = added_by_change(root, base)
    out = []
    for record in records:
        if record["kind"] != "code" or record["lines"] <= SOFT_FILE_LINES:
            continue
        count = added.get(record["path"])
        if count is None:
            continue
        held = length_at_base(root, base, record["path"])
        reach = held + count
        assert reach >= record["lines"], f"{record['path']} is {record['lines']} lines now and held {held} at {base} in {root} before this change added {count}, so the reach is {reach}; a reach below the length being judged would clear a file the change pushed over its ceiling"
        if reach > record["ceiling"]:
            record["reach"] = reach
            out.append(record)
    assert all(record["reach"] > record["ceiling"] and record["lines"] > SOFT_FILE_LINES for record in out), f"the cap-crossing rule over {root} lists a file it did not judge as crossing, and the trigger is a reach past the ceiling on a file above the soft cap — a row outside that is a refusal on no ground"
    return out, base