import json

HUMAN_ONLY_SET = ".github/scripts/human-only-paths.json"


def load_human_only(root):
    path = root / HUMAN_ONLY_SET
    if not path.is_file():
        return ()
    try:
        entries = json.loads(path.read_text(encoding="utf-8")).get("paths", [])
    except (OSError, ValueError, AttributeError):
        return ()
    out = []
    assert isinstance(entries, list), f"{path} declares the human-only paths as a list and the {type(entries).__name__} in it would be iterated as keys, marking a declaration that was never written"
    for entry in entries:
        raw = entry if isinstance(entry, str) else (entry or {}).get("path")
        if isinstance(raw, str) and raw.strip():
            out.append(raw.strip().replace("./", "", 1).rstrip("/"))
    declared = tuple(sorted(set(out)))
    assert all(entry == entry.strip().replace("./", "", 1).rstrip("/") for entry in declared), f"the {len(declared)} human-only paths {path} declares are matched against repo-relative files and {[entry for entry in declared if entry != entry.strip().replace('./', '', 1).rstrip('/')]} would never match a file"
    return declared


def is_human_only(rel, declared):
    assert isinstance(rel, str), f"a file is matched against the human-only declarations by its repo-relative path and got {type(rel).__name__}"
    assert isinstance(declared, (list, tuple)), f"the declarations are matched path by path and {type(declared).__name__} holds no path to walk"
    return any(rel == path or rel.startswith(path + "/") for path in declared)
