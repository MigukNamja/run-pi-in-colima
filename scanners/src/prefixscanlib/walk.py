import os
from pathlib import Path

from ccnscanlib.walk import walk_skip
from prefixscanlib.group import MIN_FILES, clash_for, group_names, list_dir
from prefixscanlib.humanonly import is_human_only, load_human_only

ROOT_DIR_NAMES = ("src", "test", "guards", "payload")


def join_rel(rel_dir, name):
    assert isinstance(rel_dir, str), f"{name} is joined onto the directory {rel_dir!r} and a {type(rel_dir).__name__} joins into no repo-relative path"
    joined = name if rel_dir in ("", ".") else f"{rel_dir}/{name}"
    assert joined and not joined.startswith("/") and not joined.startswith("./"), f"the scan walks {joined!r} as a repo-relative path and {name!r} under {rel_dir!r} joined into one that is not"
    return joined


def violation(site, prefix, files):
    rel_dir, directory, all_names, declared = site
    assert isinstance(site, tuple) and len(site) == 4, f"the violation for the prefix {prefix} was built against {site!r}, which is not the (rel_dir, directory, all_names, declared) quadruple the walk of the directory holds"
    assert files, f"the violation for the prefix {prefix} in {rel_dir} names no file, so it would propose a move of nothing and still be reported"
    clash = clash_for(directory, prefix, all_names)
    row = {
        "prefix": prefix,
        "dir": rel_dir,
        "files": files,
        "clash": clash,
        "humanOnly": all(is_human_only(join_rel(rel_dir, name), declared) for name in files),
    }
    assert isinstance(declared, (list, tuple)), f"every one of the {len(files)} files the prefix {prefix} groups is matched against the declared human-only paths and a {type(declared).__name__} holds none to match"
    return row


def dir_violations(rel_dir, directory, under, declared):
    files, subdirs = list_dir(directory)
    floor = None if Path(rel_dir).name in ROOT_DIR_NAMES else Path(rel_dir).name
    groups = group_names(files, floor) if under else []
    site = (rel_dir, directory, files + subdirs, declared)
    found = [violation(site, prefix, hits) for prefix, hits in groups]
    assert all(len(found_group["files"]) >= MIN_FILES for found_group in found), f"every group the walk of {rel_dir} reports holds at least {MIN_FILES} names and {[len(found_group['files']) for found_group in found]} — a smaller group is names that happen to agree, not a directory to move"
    assert all("/" not in name for name in subdirs), f"the {len(subdirs)} subdirectories the walk of {rel_dir} descends into are names it joins onto {rel_dir!r} and {[name for name in subdirs if '/' in name]} would join into a path outside that directory"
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
    assert out == sorted(out, key=lambda v: (v["dir"], v["prefix"])), f"the {len(out)} violations the scan of {root} reports come back in directory then prefix order and the report prints them in that order, so a scan that returned them another way would render differently on every run"
    assert len(out) == len({entry_key(item) for item in out}), f"the {len(out)} violations the scan of {root} report hold one baseline entry each and {[item['prefix'] for item in out]} repeats a key the baseline would count twice"
    return out


def entry_key(item):
    assert isinstance(item["dir"], str), f"the key the baseline holds for the prefix {item['prefix']!r} joins the directory {item['dir']!r} onto it and a {type(item['dir']).__name__} joins into no path"
    key = join_rel(item["dir"], item["prefix"])
    assert key and not key.startswith("/") and not key.startswith("./"), f"the key for the prefix {item['prefix']!r} is the entry the baseline stores and compares as a repo-relative path, and {key!r} compares against no file"
    return key


def derived_copies(root, items):
    assert isinstance(items, list), f"the generated copies are matched to the violations the scan found and a {type(items).__name__} matches none of them"
    sandcastle = root / ".sandcastle"
    if not sandcastle.is_dir():
        return {}
    names = sorted(os.listdir(sandcastle))
    copies = {entry_key(v): [n for n in names if n.startswith(v["prefix"] + "-")] for v in items if Path(v["dir"]).name == "src"}
    assert all(Path(key).parent.name == "src" for key in copies), f"only a source prefix's generated copies are reported and {[key for key in copies if Path(key).parent.name != 'src']} sits outside src, where the provisioner writes nothing"
    return copies
