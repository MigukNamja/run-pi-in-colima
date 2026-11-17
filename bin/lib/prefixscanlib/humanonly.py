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
    for entry in entries:
        raw = entry if isinstance(entry, str) else (entry or {}).get("path")
        if isinstance(raw, str) and raw.strip():
            out.append(raw.strip().replace("./", "", 1).rstrip("/"))
    return tuple(sorted(set(out)))


def is_human_only(rel, declared):
    return any(rel == path or rel.startswith(path + "/") for path in declared)
