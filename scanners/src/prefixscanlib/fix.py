import json
import os
import posixpath
import subprocess

from ccnscanlib.common import die
from prefixscanlib.baseline import load_entries, write_entries
from prefixscanlib.humanonly import is_human_only, load_human_only
from prefixscanlib.refs import leftover, needle_for, rewrite_text
from prefixscanlib.walk import derived_copies, entry_key, join_rel

MAX_BYTES = 2_000_000
CLOSING = "every UPDATE line must be resolved and --check re-run"


def select(root, items, target):
    chosen = posixpath.normpath(os.path.relpath(target, root) if os.path.isabs(target) else target)
    return items if chosen == "." else [item for item in items if item["dir"] == chosen]


def refusals(root, items, derived):
    declared = load_human_only(root)
    indexed = subprocess.run(["git", "ls-files", "-z", "--cached"], cwd=root, capture_output=True, check=False)
    if indexed.returncode != 0:
        die(f"{root} is not a git work tree — --fix moves files with git mv")
    staged = set(indexed.stdout.decode("utf-8", "replace").split("\0"))
    out = []
    for item in items:
        key = entry_key(item)
        sources = [join_rel(item["dir"], name) for name in item["files"]]
        if item["clash"]:
            out.append(f"refused {key}: name clash — {item['clash']} already exists in {item['dir']}")
        if any(is_human_only(rel, declared) for rel in sources):
            out.append(f"refused {key}: human-only path — a human moves these files")
        loose = sorted(set(sources) - staged)
        if loose:
            out.append(f"refused {key}: {len(loose)} file(s) are not in the index, so git mv cannot move them — git add them first: {', '.join(loose)}")
        if derived.get(key):
            out.append(f"refused {key}: {len(derived[key])} generated copies under .sandcastle follow this source — the provisioner regenerates them, never the mover")
    return out


def tracked_files(root):
    done = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=root, capture_output=True, check=False)
    if done.returncode != 0:
        die(f"{root} is not a git work tree — --fix moves files with git mv")
    return sorted(p for p in done.stdout.decode("utf-8", "replace").split("\0") if p and (root / p).is_file())


def read_text(path):
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        return path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def plan_rewrites(root, mapping):
    needle = needle_for(mapping)
    writes, updates = {}, []
    for rel in tracked_files(root):
        text = read_text(root / rel)
        if text is None:
            continue
        new_rel = mapping.get(rel, rel)
        after, handled = rewrite_text(text, rel, new_rel, mapping)
        if after != text:
            writes[new_rel] = after
        updates.extend({"file": new_rel, "line": n, "text": line} for n, line in leftover(after, handled, needle))
    return writes, sorted(updates, key=lambda u: (u["file"], u["line"]))


def move_all(root, chosen):
    for item in chosen:
        target = entry_key(item)
        (root / target).mkdir(parents=True, exist_ok=True)
        sources = [join_rel(item["dir"], name) for name in item["files"]]
        done = subprocess.run(["git", "mv", *sources, target + "/"], cwd=root, capture_output=True, text=True, check=False)
        if done.returncode != 0:
            die(f"git mv failed for prefix {item['prefix']}: {done.stderr.strip()}")


def drop_baselined(path, chosen):
    entries = load_entries(path)
    moved = {entry_key(item) for item in chosen}
    if entries and moved & set(entries):
        write_entries(path, [e for e in entries if e not in moved])


def emit(report, as_json):
    if as_json:
        print(json.dumps(report, indent=2, sort_keys=True))
        return
    for line in report["refused"] + [f"moved {len(m['files'])} files with prefix {m['prefix']} to directory {m['prefix']}" for m in report["moved"]]:
        print(line)
    for u in report["update"]:
        print(f"UPDATE {u['file']}:{u['line']}: {u['text']}")
    if not report["refused"]:
        print(CLOSING)


def run_fix(root, items, target, baseline, as_json):
    chosen = select(root, items, target)
    refused = refusals(root, chosen, derived_copies(root, items))
    if refused:
        emit({"moved": [], "refused": refused, "update": []}, as_json)
        return 2
    mapping = {join_rel(i["dir"], n): f"{entry_key(i)}/{n}" for i in chosen for n in i["files"]}
    writes, updates = plan_rewrites(root, mapping) if mapping else ({}, [])
    move_all(root, chosen)
    for rel, text in writes.items():
        (root / rel).write_text(text, encoding="utf-8")
    drop_baselined(baseline, chosen)
    moved = [{"prefix": i["prefix"], "dir": i["dir"], "target": entry_key(i), "files": list(i["files"])} for i in chosen]
    emit({"moved": moved, "refused": [], "update": updates}, as_json)
    return 0
