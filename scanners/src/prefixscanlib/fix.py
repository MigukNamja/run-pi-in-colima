import json
import os
import posixpath
import subprocess

from ccnscanlib.common import raise_fault
from prefixscanlib.baseline import load_entries, write_entries
from prefixscanlib.humanonly import is_human_only, load_human_only
from prefixscanlib.refs import leftover, needle_for, rewrite_text
from prefixscanlib.walk import derived_copies, entry_key, join_rel

MAX_BYTES = 2_000_000
CLOSING = "every UPDATE line must be resolved and --check re-run"


def select(root, items, target):
    assert isinstance(items, list), f"the prefixes --fix {target} selects come from the scan of {root} and a {type(items).__name__} selects none of them"
    chosen = posixpath.normpath(os.path.relpath(target, root) if os.path.isabs(target) else target)
    selected = items if chosen == "." else [item for item in items if item["dir"] == chosen]
    assert chosen == "." or all(item["dir"] == chosen for item in selected), f"the {len(selected)} violations --fix {target} selected all sit in {chosen} and {[item['dir'] for item in selected if item['dir'] != chosen]} sits outside it, so the run would move a directory the human never named"
    return selected


def refusals(root, items, derived):
    assert isinstance(items, list), f"the prefixes {root} refuses are named one per violation and a {type(items).__name__} names none"
    declared = load_human_only(root)
    indexed = subprocess.run(["git", "ls-files", "-z", "--cached"], cwd=root, capture_output=True, check=False)
    if indexed.returncode != 0:
        raise_fault(f"{root} is not a git work tree — --fix moves files with git mv")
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
    assert len(set(out)) == len(out), f"the {len(items)} violations under {root} refuse at most once each and {[reason for reason in out]} names a prefix the human would be told to fix twice"
    return out


def tracked_files(root):
    done = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=root, capture_output=True, check=False)
    if done.returncode != 0:
        raise_fault(f"{root} is not a git work tree — --fix moves files with git mv")
    paths = sorted(p for p in done.stdout.decode("utf-8", "replace").split("\0") if p and (root / p).is_file())
    assert all(not path.startswith("/") for path in paths), f"the {len(paths)} files the rewrite reads are named relative to {root} and {[path for path in paths if path.startswith('/')]} would be read as an absolute path outside it"
    assert len(paths) == len(set(paths)), f"git listed the {len(paths)} files the rewrite walks once each and {[path for path in paths]} lists one twice, so the same file would be rewritten twice"
    return paths


def read_text(path):
    assert isinstance(path, os.PathLike), f"the text of {path} is read whole for the rewrite and a {type(path).__name__} has nothing to stat"
    assert path.name, f"{path} is read by the name git listed it under and an empty name names no file in the tree"
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        return path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def plan_rewrites(root, mapping):
    assert isinstance(mapping, dict), f"the rewrite maps every source path under {root} to the path it moves to and a {type(mapping).__name__} maps none of them"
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
    assert all(update["line"] >= 1 for update in updates), f"the {len(updates)} lines the rewrite could not resolve are reported by the line the human reads them on and {[update['line'] for update in updates if update['line'] < 1]} names no line of the file it points at"
    return writes, sorted(updates, key=lambda u: (u["file"], u["line"]))


def move_all(root, chosen):
    assert isinstance(chosen, list), f"the prefixes move_all moves under {root} are one entry per violation and a {type(chosen).__name__} moves none of them"
    for item in chosen:
        target = entry_key(item)
        (root / target).mkdir(parents=True, exist_ok=True)
        sources = [join_rel(item["dir"], name) for name in item["files"]]
        done = subprocess.run(["git", "mv", *sources, target + "/"], cwd=root, capture_output=True, text=True, check=False)
        if done.returncode != 0:
            raise_fault(f"git mv failed for prefix {item['prefix']}: {done.stderr.strip()}")
    assert all((root / entry_key(item)).is_dir() for item in chosen), f"the {len(chosen)} prefixes moved under {root} each have the directory their files were moved into and {[entry_key(item) for item in chosen if not (root / entry_key(item)).is_dir()]} holds no moved file"


def drop_baselined(path, chosen):
    assert isinstance(chosen, list), f"the baseline entries for the prefixes moved out of their directories are the stale ones and a {type(chosen).__name__} carries none"
    entries = load_entries(path)
    moved = {entry_key(item) for item in chosen}
    kept = [entry for entry in entries or [] if entry not in moved]
    if entries and moved & set(entries):
        write_entries(path, kept)
    assert all(entry not in moved for entry in kept), f"{path} keeps the {len(kept)} entries whose prefixes still violate after the move and {[entry for entry in kept if entry in moved]} was moved, so the next run would report it as stale"


def emit(report, as_json):
    assert isinstance(report, dict), f"--fix reports what it moved, what it refused and what it could not resolve as one {type(report).__name__} and the human reads all three from it"
    assert all(isinstance(move["files"], list) for move in report["moved"]), f"the {len(report['moved'])} prefixes the run reports moving each name the files it moved and {[move['prefix'] for move in report['moved'] if not isinstance(move['files'], list)]} would be reported moved with nothing counted"
    if as_json:
        print(json.dumps(report, indent=2, sort_keys=True))
        return
    for line in report["refused"] + [f"moved {len(m['files'])} files with prefix {m['prefix']} to directory {m['prefix']}" for m in report["moved"]]:
        print(line)
    for u in report["update"]:
        print(f"UPDATE {u['file']}:{u['line']}: {u['text']}")
    if not report["refused"]:
        print(CLOSING)


def run_fix(root, items, args, baseline):
    target, as_json = args.fix, args.json
    assert isinstance(items, list), f"run_fix moves the prefixes the scan found under {target} and a {type(items).__name__} carries no violation to move"
    chosen = select(root, items, target)
    refused = refusals(root, chosen, derived_copies(root, items))
    if refused:
        emit({"moved": [], "refused": refused, "update": []}, as_json)
        return 2
    mapping = {join_rel(i["dir"], n): f"{entry_key(i)}/{n}" for i in chosen for n in i["files"]}
    writes, updates = plan_rewrites(root, mapping) if mapping else ({}, [])
    move_all(root, chosen)
    assert all(not os.path.isabs(rel) for rel in writes), f"the {len(writes)} rewritten files land under {root} and {[rel for rel in writes if os.path.isabs(rel)]} would be written outside the tree"
    for rel, text in writes.items():
        (root / rel).write_text(text, encoding="utf-8")
    drop_baselined(baseline, chosen)
    moved = [{"prefix": i["prefix"], "dir": i["dir"], "target": entry_key(i), "files": list(i["files"])} for i in chosen]
    emit({"moved": moved, "refused": [], "update": updates}, as_json)
    return 0
