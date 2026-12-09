import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(Path(__file__).resolve().parent))

from ccnscanlib.filescan import DATA_LINES_CEILING, FILE_LINES_CEILING, file_kind
from ccnscanlib.softscan import SOFT_FILE_LINES, SOFT_FUNCTION_LINES
from ccnscanlib.walk import CCN_CEILING, LINES_CEILING, is_source, scan_file_text


def base_text(rel, base):
    r = subprocess.run(["git", "show", f"{base}:{rel}"], cwd=ROOT, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def worst(fns):
    out = {}
    for f in fns:
        cur = out.get(f["name"], (0, 0))
        out[f["name"]] = (max(cur[0], f["ccn"]), max(cur[1], f["lines"]))
    return out


def function_findings(rel, now, before, new_file):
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
    return found


def recorded_lines():
    try:
        return json.loads((ROOT / ".filelength-baseline.json").read_text())
    except (OSError, ValueError):
        return {}


def length_findings(rel, text, new_file):
    kind = file_kind(rel, FILE_LINES_CEILING, DATA_LINES_CEILING)
    if kind is None:
        return []
    lines = len(text.splitlines())
    recorded = recorded_lines().get(rel)
    ceiling = max(kind[1], recorded or 0)
    if lines > ceiling:
        return [f"{rel}: {lines} lines > ceiling {ceiling}"]
    if new_file and kind[0] == "code" and lines > SOFT_FILE_LINES:
        return [f"{rel}: {lines} lines > soft {SOFT_FILE_LINES} in a new file (needs a Soft-limit trailer)"]
    return []


def check(rel, base):
    text = (ROOT / rel).read_text(errors="replace")
    before = base_text(rel, base)
    new_file = before is None
    found = length_findings(rel, text, new_file)
    if is_source(Path(rel).name):
        prior = [] if new_file else scan_file_text(rel, before)
        found += function_findings(rel, scan_file_text(rel, text), prior, new_file)
    return found


def main():
    base = sys.argv[2]
    for rel in sys.argv[3:]:
        for line in check(rel, base):
            print(line)


main()
