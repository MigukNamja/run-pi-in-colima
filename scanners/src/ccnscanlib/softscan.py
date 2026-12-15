"""The soft-limit pass (--soft, issue #834): a warning, never a failure."""

import json
import os
import re
import subprocess
from functools import partial
from pathlib import Path, PurePosixPath

from ccnscanlib.filescan import file_kind
from ccnscanlib.walk import is_source, scan_file, skip_entry

SOFT_FILE_LINES = 200
SOFT_FUNCTION_LINES = 50
TRAILER_KEY = "Soft-limit"
CONTROL_CHARS = re.compile(r"[\r\n\x00-\x1f\x7f]")


def one_line(text):
    assert isinstance(text, str), f"one_line folds the note {text!r} of type {type(text).__name__} into one line, and a note that is not text raises inside the fold instead of reaching the line it names"
    out = CONTROL_CHARS.sub(" ", text)
    assert not CONTROL_CHARS.search(out), f"one_line folded {text!r} into {out!r}, which still carries a line break or control character and could forge a second soft-limit line"
    return out


def gitCodeAndOut(root, argv):
    assert all(isinstance(arg, str) for arg in argv), f"git runs {argv!r} in {root} as one argument each, and a non-text argument would hand subprocess a value it cannot pass to the process"
    done = subprocess.run(["git", "-C", str(root), *argv], capture_output=True, text=True)
    assert isinstance(done.stdout, str), f"git {argv!r} in {root} answered on stdout with {type(done.stdout).__name__}, and every caller strips or splits it as the text it asked for with text=True"
    return done.returncode, done.stdout


def resolve_ref(root, ref):
    assert isinstance(ref, str) and ref, f"resolve_ref asked {root} to verify {ref!r}, which is {type(ref).__name__}; a blank ref verifies nothing and reads as a HEAD the tree does not have"
    code, out = gitCodeAndOut(root, ["rev-parse", "--verify", "-q", f"{ref}^{{commit}}"])
    resolved = out.strip() if code == 0 and out.strip() else None
    assert resolved is None or len(resolved) == 40, f"resolving {ref!r} in {root} gave {resolved!r}, and a ref that resolves to anything but a full commit sha would make the base comparison read the wrong tree"
    return resolved


def base_candidates(args):
    candidates = [ref for ref in (args.base, os.environ.get("VERIFY_BASE"), "origin/main", "main") if ref]
    assert not args.base or candidates[0] == args.base, f"resolve_base tries {candidates!r} in order and the run's own --base is {args.base!r}, which must come first or the ambient VERIFY_BASE overrides an explicit base"
    assert all(ref for ref in candidates), f"the {len(candidates)} candidate bases {candidates!r} carry a blank ref, and a blank one is verified against every candidate's tree before the real ones are tried"
    return candidates


def merge_base_of(root, ref):
    assert isinstance(ref, str) and ref, f"merge_base_of read {root} against {ref!r}, which is {type(ref).__name__}; a blank ref has no merge base and reads as a tree that shares no history with HEAD"
    code, out = gitCodeAndOut(root, ["merge-base", ref, "HEAD"])
    found = out.strip() if code == 0 and out.strip() else None
    assert found is None or len(found) == 40, f"the merge base of {ref!r} with HEAD in {root} is {found!r}, and a base that is neither missing nor a full commit sha diffs the soft pass against the wrong tree"
    return found


def merge_head(root):
    """The one commit an in-progress merge brings in, or None.

    Merging the base branch into a branch writes that branch's tip into
    MERGE_HEAD, and the tree the merge produces already carries the base's
    history — so the change worth reading is what the branch adds on top of that
    tip, not what both sides added since they parted. An octopus merge writes one
    sha per parent and `git merge --squash` writes none: neither names a single
    incoming history, so both answer None and leave the fork point to decide.
    """
    code, out = gitCodeAndOut(root, ["rev-parse", "-q", "--absolute-git-dir"])
    assert code == 0 or not out.strip(), f"resolving the git directory of {root} exited {code} and named {out.strip()!r}, and a git directory that is both unnamed and read would look for a MERGE_HEAD the repository does not have"
    if code != 0 or not out.strip():
        return None
    heads = Path(out.strip(), "MERGE_HEAD")
    if not heads.is_file():
        return None
    shas = [line for line in heads.read_text(encoding="utf-8").split() if line]
    assert all(len(sha) == 40 for sha in shas), f"MERGE_HEAD in {root} lists {shas!r}, and a merge head that is not a full commit sha would diff the change against a history that never resolved"
    return shas[0] if len(shas) == 1 else None


def carries(root, incoming, ref):
    assert isinstance(incoming, str) and len(incoming) == 40, f"carries asks {root} whether the merge head {incoming!r} is an ancestor of {ref!r}, and a merge head that is not a full commit sha gets an answer on usage rather than on ancestry"
    assert isinstance(ref, str) and ref, f"carries asks {root} whether {incoming!r} is an ancestor of the candidate {ref!r}, and a blank candidate names no history and reads as an ancestry the merge does not carry"
    code, _ = gitCodeAndOut(root, ["merge-base", "--is-ancestor", incoming, ref])
    assert code in (0, 1), f"git merge-base --is-ancestor {incoming} {ref} in {root} exited {code}, which is a plumbing error rather than an answer, and a base picked on a test that errored would read the change against history that may not be in it"
    return code == 0


def base_of(root, incoming, ref):
    held = merge_base_of(root, ref)
    assert held is None or len(held) == 40, f"the fork point of the candidate {ref!r} in {root} resolved to {held!r}, and a fork point that is neither missing nor a full commit sha is a tree no candidate can name"
    if held is None or incoming is None:
        return held
    chosen = incoming if carries(root, incoming, ref) else held
    assert chosen is None or len(chosen) == 40, f"base_of chose {chosen!r} for the candidate {ref!r} in {root}, and a base that is neither the fork point nor the commit a merge brings in is a tree the soft pass cannot diff against"
    return chosen


def resolve_base(root, args):
    head = resolve_ref(root, "HEAD")
    if head is None:
        return None, None
    incoming = merge_head(root)
    merge_base = next(filter(None, map(partial(base_of, root, incoming), base_candidates(args))), None)
    assert merge_base is None or len(merge_base) == 40, f"resolve_base chose {merge_base!r} of {base_candidates(args)!r} as the base of {root}, and only a missing base or a full commit sha is one the soft pass can diff against"
    assert len(head) == 40, f"resolve_base reports the HEAD of {root} as {head!r}, and the soft pass prints 'base is HEAD, only uncommitted files judged' when the base equals it, so anything but a full sha silences that note on every run"
    return merge_base, head


def diff_new_paths(root, merge_base):
    code, out = gitCodeAndOut(root, ["diff", "--name-status", "-z", "--relative", "-M100%", merge_base])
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
    assert all(not path.startswith("/") for path in new), f"git diff --relative in {root} listed {len(new)} new paths against {merge_base} and {next((path for path in new if path.startswith('/')), None)!r} is absolute, so new_judged_files would join the tree root onto a path outside it"
    assert all(path for path in new), f"the {len(new)} new paths of {merge_base} in {root} carry an empty entry, which is the tree root itself and is not a file the soft pass can warn about"
    return new


def untracked_paths(root):
    code, out = gitCodeAndOut(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    found = {path for path in out.split("\0") if path} if code == 0 else set()
    assert all(not path.startswith("/") for path in found), f"ls-files --others in {root} listed {len(found)} untracked paths and {next((path for path in found if path.startswith('/')), None)!r} is absolute, so new_judged_files would judge a path outside the tree"
    assert code == 0 or not found, f"ls-files --others in {root} exited {code} and still listed {len(found)} untracked paths, and a failed listing read as nothing untracked lets new files past the soft pass unjudged"
    return found


def judged(rel):
    assert not rel.startswith("/"), f"judged was asked about {rel!r}, which PurePosixPath reads as an absolute path; a file outside the tree root would be judged against the tree's own skip list"
    parts = PurePosixPath(rel).parts
    assert ".." not in parts, f"judged was asked about {rel!r}, whose parent component PurePosixPath keeps as a name; a path that climbs out of the tree would be judged against a skip list that names no directory above the root"
    for depth in range(len(parts) - 1):
        if skip_entry("/".join(parts[:depth]) or ".", parts[depth]):
            return False
    return file_kind(rel, 0, 0) == ("code", 0)


def new_judged_files(root, merge_base):
    paths = diff_new_paths(root, merge_base) | untracked_paths(root)
    found = sorted(rel for rel in paths if judged(rel) and (root / rel).is_file())
    assert all(judged(rel) for rel in found), f"the {len(found)} files new_judged_files listed against {merge_base} in {root} include one the skip list refuses, and a skipped tree would be walked twice or warned about after the census never counted it"
    assert all((root / rel).is_file() for rel in found), f"the {len(found)} files new_judged_files listed against {merge_base} in {root} include one that is not a file in the tree, and warnings_for would raise on a path the walk never reached"
    return found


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
    assert all(warning["lines"] > warning["soft"] for warning in out), f"the {len(out)} warnings for {rel} cite a limit none of them exceeds, and a file inside its own ceiling would fail a push the soft pass exists only to warn on"
    assert all(warning["path"] == rel for warning in out), f"the {len(out)} warnings read from {rel} name {[w['path'] for w in out]}, and a warning for another file is acknowledged by a trailer keyed to the wrong path"
    return out


def trailer_entry(line):
    assert isinstance(line, str), f"trailer_entry parsed {line!r} as {type(line).__name__}, and commit_trailers hands it the lines of git interpret-trailers' output"
    key, _, rest = line.partition(": ")
    if key != TRAILER_KEY:
        return None
    path, sep, reason = rest.partition(": ")
    entry = (path, reason.strip()) if sep and path and reason.strip() else None
    assert entry is None or (entry[0] and entry[1]), f"the Soft-limit trailer {line!r} of a commit reads as {entry!r}, and an entry with a blank path acknowledges nothing while appearing to acknowledge the run"
    return entry


def commit_trailers(root, message):
    assert isinstance(message, str), f"commit_trailers read the message of a commit in {root} as {type(message).__name__}, and interpret-trailers parses text it is given on stdin"
    done = subprocess.run(["git", "-C", str(root), "interpret-trailers", "--parse"], input=message, capture_output=True, text=True)
    entries = [entry for entry in map(trailer_entry, done.stdout.splitlines()) if entry] if done.returncode == 0 else []
    assert len(entries) <= len(done.stdout.splitlines()), f"the commit in {root} yielded {len(entries)} trailer entries out of {len(done.stdout.splitlines())} parsed line(s), and a filter that invents entries acknowledges warnings no commit carries"
    return entries


def acknowledgements(root, merge_base):
    assert isinstance(merge_base, str) and merge_base, f"acknowledgements read the commits after {merge_base!r} in {root}, and a blank base makes git log read every commit as inside the range"
    code, out = gitCodeAndOut(root, ["log", f"{merge_base}..HEAD", "-z", "--format=%B"])
    if code != 0:
        return {}
    found = {}
    for message in out.split("\0"):
        for path, reason in commit_trailers(root, message):
            found.setdefault(path, reason)
    assert all(not path.startswith("/") for path in found), f"the {len(found)} acknowledgements after {merge_base} in {root} are keyed to {[path for path in found if path.startswith('/')]} and an absolute key never matches the relative path a warning carries"
    assert all(reason for reason in found.values()), f"the {len(found)} acknowledgements after {merge_base} in {root} carry a blank reason, and soft_pass would print 'acknowledged:' with nothing after it"
    return found


def warning_line(warning):
    if warning["kind"] == "file":
        text = f"soft-limit {warning['path']} lines={warning['lines']} soft={warning['soft']}"
    else:
        text = f"soft-limit {warning['path']}:{warning['line']} {warning['name']} lines={warning['lines']} soft={warning['soft']}"
    reason = warning.get("acknowledged")
    line = f"{text} acknowledged: {reason}" if reason else text
    assert warning["path"] in line, f"the line for {warning['path']!r} reads {line!r} and names no file, so a human reading the soft pass cannot tell which file to acknowledge"
    assert ("acknowledged" in line) == bool(reason), f"the line for {warning['path']!r} reads {line!r} with its acknowledgement marker disagreeing with the {reason!r} the soft pass attached, and the summary counts the two differently"
    return line


def soft_report(args, note, warnings):
    assert all({"path", "lines", "soft"} <= warning.keys() for warning in warnings), f"soft_report was asked to report {len(warnings)} warnings and {next((w for w in warnings if 'path' not in w), None)!r} carries no path, so warning_line raises before the run prints the line a human reads"
    assert all(warning["soft"] in (SOFT_FILE_LINES, SOFT_FUNCTION_LINES) for warning in warnings), f"the {len(warnings)} warnings soft_report prints cite the ceilings {[w['soft'] for w in warnings]} and a warning citing a limit the pass does not enforce asks a human to fix a number nothing checks"
    if args.json:
        print(json.dumps({"note": note, "count": len(warnings), "warnings": warnings}, indent=2))
        return
    if note:
        print(one_line(note))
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
    assert all(warning.get("acknowledged") == acks.get(warning["path"]) for warning in warnings), f"the soft pass over {root} attached acknowledgements {acks!r} to {[w['path'] for w in warnings]} and one landed on the wrong file, so one trailer silences a warning it never named"
    assert all((root / warning["path"]).is_file() for warning in warnings), f"the soft pass over {root} warns about {[w['path'] for w in warnings]} and one is not a file in the tree, so no trailer can ever acknowledge it"
    soft_report(args, note, warnings)
    return 0
