import json
import subprocess

from ccnscanlib.common import die

BASELINE_NAME = ".prefixgroup-baseline.json"
MAIN_REFS = ("main", "origin/main")


def load_entries(path):
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as error:
        die(f"{path}: the baseline cannot be read ({error})")
    return parse_entries(path, raw)


def parse_entries(path, raw):
    try:
        data = json.loads(raw)
    except ValueError as error:
        die(f"{path}: the baseline is unparsable ({error})")
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not all(isinstance(e, str) for e in entries):
        die(f'{path}: the baseline must be {{"entries": ["<dir>/<prefix>", ...]}}')
    return sorted(set(entries))


def write_entries(path, entries):
    try:
        path.write_text(json.dumps({"entries": sorted(entries)}, indent=2) + "\n")
    except OSError as error:
        die(f"{path}: the baseline cannot be written ({error})")


def git_out(root, args):
    try:
        done = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=False)
    except OSError:
        return None
    return done.stdout if done.returncode == 0 else None


def main_entries(root, path):
    try:
        rel = path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None
    for ref in MAIN_REFS:
        base = git_out(root, ["merge-base", "HEAD", ref])
        raw = git_out(root, ["show", f"{base.strip()}:{rel}"]) if base else None
        if raw is not None:
            return parse_entries(path, raw)
    return None
