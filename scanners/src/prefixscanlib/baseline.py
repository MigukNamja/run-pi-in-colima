import json
import subprocess

from ccnscanlib.common import raise_fault

BASELINE_NAME = ".prefixgroup-baseline.json"
MAIN_REFS = ("main", "origin/main")


def load_entries(path):
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except OSError as error:
        raise_fault(f"{path}: the baseline cannot be read ({error})")
    entries = parse_entries(path, raw)
    assert isinstance(entries, list), f"{path} holds the entries every run refuses against and the {type(entries).__name__} parsed out of it is not a list of prefixes to diff"
    assert entries == sorted(set(entries)), f"{path} holds the {len(entries)} prefixes the ratchet compares in sorted order, and {entries} read back in another order would rewrite the file on every run"
    return entries


def parse_entries(path, raw):
    assert isinstance(raw, str), f"parse_entries parses the text of {path} and got {type(raw).__name__}, which raises TypeError past the ValueError the malformed-baseline message catches"
    try:
        data = json.loads(raw)
    except ValueError as error:
        raise_fault(f"{path}: the baseline is unparsable ({error})")
    entries = data.get("entries") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not all(isinstance(e, str) for e in entries):
        raise_fault(f'{path}: the baseline must be {{"entries": ["<dir>/<prefix>", ...]}}')
    unique = sorted(set(entries))
    assert len(unique) == len(set(unique)), f"the {len(entries)} entries {path} lists collapse to {len(unique)} distinct prefixes, and the ratchet counts a prefix once — a duplicate would let one prefix be counted twice against a raise"
    return unique


def write_entries(path, entries):
    assert isinstance(entries, list), f"{path} is rewritten from the prefixes the run holds and only a {type(entries).__name__} carries one entry per prefix"
    assert all(isinstance(entry, str) for entry in entries), f"every entry written to {path} is a <dir>/<prefix> string and {[entry for entry in entries if not isinstance(entry, str)]} would be written as a value the next run refuses"
    try:
        path.write_text(json.dumps({"entries": sorted(entries)}, indent=2) + "\n")
    except OSError as error:
        raise_fault(f"{path}: the baseline cannot be written ({error})")


def git_out(root, args):
    assert isinstance(args, (list, tuple)), f"git {' '.join(args)} runs in {root} as one argv and a {type(args).__name__} would be handed to git as a single argument instead of a command"
    try:
        done = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=False)
    except OSError:
        return None
    out = done.stdout if done.returncode == 0 else None
    assert out is None or isinstance(out, str), f"git {' '.join(args)} ran in {root} and returned {done.returncode}, and the {type(out).__name__} it handed back is what the caller reads as a commit id"
    return out


def main_entries(root, path):
    try:
        rel = path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None
    assert rel and not rel.startswith("/"), f"the baseline {path} sits at {rel} inside the checkout at {root}, the path git show reads out of main, and an absolute or empty path reads no file there"
    for ref in MAIN_REFS:
        base = git_out(root, ["merge-base", "HEAD", ref])
        raw = git_out(root, ["show", f"{base.strip()}:{rel}"]) if base else None
        if raw is not None:
            entries = parse_entries(path, raw)
            assert isinstance(entries, list), f"the entries {path} held on {ref} are what the ratchet shrinks against and {type(entries).__name__} is not a list of prefixes to diff"
            return entries
    return None
