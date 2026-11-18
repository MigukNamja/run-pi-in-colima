"""The soft-limit pass (--soft, issue #834): a warning, never a failure."""

import json
import os
import subprocess
from functools import partial
from pathlib import Path, PurePosixPath

from ccnscanlib.filescan import file_kind
from ccnscanlib.walk import is_source, scan_file, skip_entry

SOFT_FILE_LINES = 200
SOFT_FUNCTION_LINES = 50
TRAILER_KEY = "Soft-limit"


def git(root, *argv):
    done = subprocess.run(["git", "-C", str(root), *argv], capture_output=True, text=True)
    return done.returncode, done.stdout


def resolve_ref(root, ref):
    code, out = git(root, "rev-parse", "--verify", "-q", f"{ref}^{{commit}}")
    return out.strip() if code == 0 and out.strip() else None


def base_candidates(args):
    return [ref for ref in (args.base, os.environ.get("VERIFY_BASE"), "origin/main", "main") if ref]


def merge_base_of(root, ref):
    code, out = git(root, "merge-base", ref, "HEAD")
    return out.strip() if code == 0 and out.strip() else None


def resolve_base(root, args):
    head = resolve_ref(root, "HEAD")
    if head is None:
        return None, None
    return next(filter(None, map(partial(merge_base_of, root), base_candidates(args))), None), head


def diff_new_paths(root, merge_base):
    code, out = git(root, "diff", "--name-status", "-z", "--relative", "-M100%", merge_base)
    if code != 0:
        return set()
    parts = out.split("\0")
    new = set()
    index = 0
    while index < len(parts) and parts[index]:
        status = parts[index]
        if status[0] in "RC":
            if status != "R100":
                new.add(parts[index + 2])
            index += 3
            continue
        if status[0] == "A":
            new.add(parts[index + 1])
        index += 2
    return new


def untracked_paths(root):
    code, out = git(root, "ls-files", "--others", "--exclude-standard", "-z")
    return {path for path in out.split("\0") if path} if code == 0 else set()


def judged(rel):
    parts = PurePosixPath(rel).parts
    for depth in range(len(parts) - 1):
        if skip_entry("/".join(parts[:depth]) or ".", parts[depth]):
            return False
    return file_kind(rel, 0, 0) == ("code", 0)


def new_judged_files(root, merge_base):
    paths = diff_new_paths(root, merge_base) | untracked_paths(root)
    return sorted(rel for rel in paths if judged(rel) and (root / rel).is_file())


def warnings_for(root, rel):
    text = (root / rel).read_text(errors="strict")
    out = []
    lines = len(text.splitlines())
    if lines > SOFT_FILE_LINES:
        out.append({"kind": "file", "path": rel, "lines": lines, "soft": SOFT_FILE_LINES})
    if is_source(rel):
        for entry in scan_file(root, rel):
            if entry["lines"] > SOFT_FUNCTION_LINES:
                out.append({"kind": "function", "path": rel, "line": entry["line"], "name": entry["name"], "lines": entry["lines"], "soft": SOFT_FUNCTION_LINES})
    return out


def trailer_entry(line):
    key, _, rest = line.partition(": ")
    if key != TRAILER_KEY:
        return None
    path, sep, reason = rest.partition(": ")
    return (path, reason.strip()) if sep and path and reason.strip() else None


def commit_trailers(root, message):
    done = subprocess.run(["git", "-C", str(root), "interpret-trailers", "--parse"], input=message, capture_output=True, text=True)
    return [entry for entry in map(trailer_entry, done.stdout.splitlines()) if entry] if done.returncode == 0 else []


def acknowledgements(root, merge_base):
    code, out = git(root, "log", f"{merge_base}..HEAD", "-z", "--format=%B")
    if code != 0:
        return {}
    found = {}
    for message in out.split("\0"):
        for path, reason in commit_trailers(root, message):
            found.setdefault(path, reason)
    return found


def warning_line(warning):
    if warning["kind"] == "file":
        text = f"soft-limit {warning['path']} lines={warning['lines']} soft={warning['soft']}"
    else:
        text = f"soft-limit {warning['path']}:{warning['line']} {warning['name']} lines={warning['lines']} soft={warning['soft']}"
    reason = warning.get("acknowledged")
    return f"{text} acknowledged: {reason}" if reason else text


def soft_report(args, note, warnings):
    if args.json:
        print(json.dumps({"note": note, "count": len(warnings), "warnings": warnings}, indent=2))
        return
    if note:
        print(note)
    for warning in warnings:
        print(warning_line(warning))
    if warnings:
        acked = sum(1 for w in warnings if w.get("acknowledged"))
        print(f"soft-limit: {len(warnings) - acked} unacknowledged, {acked} acknowledged")


def soft_pass(root, args):
    merge_base, head = resolve_base(root, args)
    if merge_base is None:
        soft_report(args, "soft limit: skipped (no base ref)", [])
        return 0
    note = "soft limit: base is HEAD, only uncommitted files judged" if merge_base == head else None
    warnings = [w for rel_warnings in map(partial(warnings_for, root), new_judged_files(root, merge_base)) for w in rel_warnings]
    acks = acknowledgements(root, merge_base)
    for warning in warnings:
        if warning["path"] in acks:
            warning["acknowledged"] = acks[warning["path"]]
    soft_report(args, note, warnings)
    return 0
