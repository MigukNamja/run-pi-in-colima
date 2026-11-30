import os
from pathlib import Path

from ccnscanlib.walk import walk_skip
from prefixscanlib.group import clash_for, group_names, list_dir
from prefixscanlib.humanonly import is_human_only, load_human_only

ROOT_DIR_NAMES = ("src", "test", "guards", "payload")


def join_rel(rel_dir, name):
    return name if rel_dir in ("", ".") else f"{rel_dir}/{name}"


def violation(rel_dir, directory, prefix, files, all_names, declared):
    clash = clash_for(directory, prefix, all_names)
    return {
        "prefix": prefix,
        "dir": rel_dir,
        "files": files,
        "clash": clash,
        "humanOnly": all(is_human_only(join_rel(rel_dir, name), declared) for name in files),
    }


def dir_violations(rel_dir, directory, under, declared):
    files, subdirs = list_dir(directory)
    floor = None if Path(rel_dir).name in ROOT_DIR_NAMES else Path(rel_dir).name
    groups = group_names(files, floor) if under else []
    found = [violation(rel_dir, directory, prefix, hits, files + subdirs, declared) for prefix, hits in groups]
    return found, subdirs


def scan_tree(root):
    declared = load_human_only(root)
    out = []
    stack = [("", False)]
    skip = walk_skip(root)
    while stack:
        rel_dir, inside = stack.pop()
        directory = root / rel_dir if rel_dir else root
        inside = inside or Path(rel_dir).name in ROOT_DIR_NAMES
        found, subdirs = dir_violations(rel_dir or ".", directory, inside, declared)
        out.extend(found)
        for name in subdirs:
            if not skip(rel_dir, name) and not os.path.islink(directory / name):
                stack.append((join_rel(rel_dir, name), inside))
    out.sort(key=lambda v: (v["dir"], v["prefix"]))
    return out


def entry_key(item):
    return join_rel(item["dir"], item["prefix"])


def derived_copies(root, items):
    sandcastle = root / ".sandcastle"
    if not sandcastle.is_dir():
        return {}
    names = sorted(os.listdir(sandcastle))
    return {entry_key(v): [n for n in names if n.startswith(v["prefix"] + "-")] for v in items if Path(v["dir"]).name == "src"}
