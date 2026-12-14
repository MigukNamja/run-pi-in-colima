import difflib
import subprocess
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(Path(__file__).resolve().parent))

from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING, file_kind
from ccnscanlib.softscan import SOFT_FILE_LINES, SOFT_FUNCTION_LINES
from ccnscanlib.walk import CCN_CEILING, LINES_CEILING, is_source, scan_file_text


def base_text(rel, base):
    assert isinstance(rel, str), f"base_text asks git for the {rel!r} it was handed at {base}, and a path that is not text raises inside the git call instead of reading as the None that marks a new file"
    assert rel.strip() != "", f"base_text was handed the blank path {rel!r} to show at {base}, and 'git show {base}:' reads the whole commit's tree rather than one file's base text"
    r = subprocess.run(["git", "show", f"{base}:{rel}"], cwd=ROOT, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def worst(fns):
    assert isinstance(fns, list), f"worst weighs the functions of one file against their base and was handed {type(fns).__name__}, which iterates keys or characters rather than one finding per function"
    out = {}
    for f in fns:
        cur = out.get(f["name"], (0, 0))
        out[f["name"]] = (max(cur[0], f["ccn"]), max(cur[1], f["lines"]))
    assert len(out) <= len(fns), f"the {len(fns)} findings worst was handed collapse to {len(out)} distinct names, so no name is weighed twice against its base"
    return out


def function_findings(rel, now, before, new_file):
    assert isinstance(now, list), f"function_findings compares the functions of {rel} against their base and was handed {type(now).__name__}, which carries no finding per function to compare"
    prior = worst(before)
    found = []
    for f in now:
        was = prior.get(f["name"], (0, 0))
        at = f"{rel}:{f['line']} {f['name']}"
        n = f["lines"]
        if f["ccn"] > CCN_CEILING and f["ccn"] > was[0]:
            found.append(f"{at}: ccn {f['ccn']} > {CCN_CEILING} (was {was[0] or 'new'})")
        if n > LINES_CEILING and n > was[1]:
            found.append(f"{at}: {n} lines > {LINES_CEILING} (was {was[1] or 'new'})")
        elif new_file and n > SOFT_FUNCTION_LINES:
            found.append(f"{at}: {n} lines > soft {SOFT_FUNCTION_LINES} in a new file (needs a Soft-limit trailer)")
    assert all(line.startswith(rel) for line in found), f"every finding for {rel} opens with that path, and {[line for line in found if not line.startswith(rel)]} does not"
    return found


def added_lines(before, now):
    assert isinstance(before, str) and isinstance(now, str), f"added_lines measured the change to one file and was handed {type(before).__name__} and {type(now).__name__}, and a side that is not text has no lines to count as added"
    opcodes = difflib.SequenceMatcher(a=before.splitlines(), b=now.splitlines(), autojunk=False).get_opcodes()
    added = sum(end - start for tag, _a1, _a2, start, end in opcodes if tag in ("insert", "replace"))
    assert 0 <= added <= len(now.splitlines()), f"the change counted {added} added lines against a {len(now.splitlines())}-line file, and a count outside that range reads line indices or a negative delta as additions, putting the reach anywhere against the ceiling"
    return added


def cap_crossed(rel, before, text, ceiling):
    assert isinstance(rel, str) and rel, f"cap_crossed named the file it judged {rel!r}, and a blank path reports a finding that names nothing for the editor to open"
    assert isinstance(ceiling, int) and ceiling > 0, f"cap_crossed judged {rel} against a ceiling of {ceiling!r}, and a reach compared against a non-positive ceiling crosses on every file in the tree"
    if before is None:
        return None
    lines = len(text.splitlines())
    reach = len(before.splitlines()) + added_lines(before, text)
    if lines <= SOFT_FILE_LINES or reach <= ceiling:
        return None
    assert reach > ceiling and lines > SOFT_FILE_LINES, f"{rel} was reported as a cap crossing on a reach of {reach} against a ceiling of {ceiling} at {lines} lines, and either side of that within its bound is a refusal this pass cannot name"
    return f"{rel}: {reach} lines by the change's additions > ceiling {ceiling}, and at {lines} it must come to soft {SOFT_FILE_LINES}"


def length_findings(rel, text, before, new_file):
    assert isinstance(text, str), f"the length of {rel} is counted in lines and was handed {type(text).__name__}, which has no lines to count against the ceiling"
    kind = file_kind(rel, FILE_LINES_CEILING, DATA_LINES_CEILING)
    if kind is None:
        return []
    lines = len(text.splitlines())
    ceiling = kind[1]
    found = []
    if lines > ceiling:
        found.append(f"{rel}: {lines} lines > ceiling {ceiling}")
    else:
        crossing = cap_crossed(rel, before, text, ceiling) if kind[0] == "code" else None
        if crossing:
            found.append(crossing)
        elif new_file and kind[0] == "code" and lines > SOFT_FILE_LINES:
            found.append(f"{rel}: {lines} lines > soft {SOFT_FILE_LINES} in a new file (needs a Soft-limit trailer)")
    assert len(found) <= 1, f"{rel} is judged once — over its ceiling, carried over it by this change, or soft in a new file — and this pass reported {len(found)} findings: {found}"
    return found


def check(rel, base):
    assert isinstance(rel, str), f"check judges the {rel!r} the caller handed it against {base}, and only a path reads as text, finds its kind and scans as source"
    text = (ROOT / rel).read_text(errors="replace")
    before = base_text(rel, base)
    new_file = before is None
    found = length_findings(rel, text, before, new_file)
    if is_source(Path(rel).name):
        prior = [] if new_file else scan_file_text(rel, before)
        found += function_findings(rel, scan_file_text(rel, text), prior, new_file)
    assert all(line.startswith(rel) for line in found), f"every finding check reports for {rel} names that path, and {[line for line in found if not line.startswith(rel)]} does not"
    return found


def main():
    assert len(sys.argv) >= 3, f"ccnfile reads its root at argv[1] and the base ref at argv[2] and was invoked as {sys.argv}, which names neither"
    base = sys.argv[2]
    assert base != "", f"ccnfile compares every path against the base ref {base!r}, and a blank ref makes 'git show :path' read the index rather than the commit the gate judges against"
    for rel in sys.argv[3:]:
        for line in check(rel, base):
            print(line)


main()
