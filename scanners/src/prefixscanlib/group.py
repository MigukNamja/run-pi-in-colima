import os

MIN_FILES = 5


def tokens_of(name):
    assert isinstance(name, str), f"a file name is text and got {name!r}"
    parts = name.split("-")
    assert "-".join(parts) == name, f"the {len(parts)} tokens of {name!r} rebuild the name they came from"
    return parts


def candidate_prefixes(names):
    names = list(names)
    assert all(isinstance(name, str) for name in names), f"every candidate is a name, got {next(name for name in names if not isinstance(name, str))!r} — the names arrive from list_dir()'s os.listdir"
    counts = {}
    for name in names:
        parts = tokens_of(name)
        for size in range(1, len(parts)):
            counts.setdefault("-".join(parts[:size]), []).append(name)
    assert all(len(hits) <= len(names) for hits in counts.values()), f"no prefix carries more names than the {len(names)} candidates hold"
    return counts


def best_prefix(names, floor):
    assert floor is None or isinstance(floor, str), f"the floor is no floor or a prefix string and got {floor!r}"
    counts = candidate_prefixes(names)
    ranked = [
        (-len(prefix.split("-")), prefix)
        for prefix, hits in counts.items()
        if len(hits) >= MIN_FILES and (floor is None or prefix.startswith(floor + "-"))
    ]
    if not ranked:
        return None
    ranked.sort()
    prefix = ranked[0][1]
    hits = counts[prefix]
    assert len(hits) >= MIN_FILES, f"the winning prefix {prefix!r} must hold at least {MIN_FILES} names to be ranked and holds {len(hits)} — ranked admits only prefixes at MIN_FILES"
    return prefix, sorted(hits)


def group_names(names, floor=None):
    names = list(names)
    assert all(isinstance(name, str) for name in names), f"every name is text, got {next(name for name in names if not isinstance(name, str))!r} — the names arrive from list_dir()'s os.listdir"
    remaining = sorted(name for name in names if not name.startswith(".") and "-" in name)
    groups = []
    while len(remaining) >= MIN_FILES:
        found = best_prefix(remaining, floor)
        if found is None:
            break
        prefix, files = found
        groups.append((prefix, files))
        taken = set(files)
        remaining = [name for name in remaining if name not in taken]
    assert all(len(files) >= MIN_FILES for _, files in groups), f"every group holds at least {MIN_FILES} names and the {len(groups)} groups hold {[len(files) for _, files in groups]}"
    return groups


def clash_for(directory, prefix, all_names):
    assert isinstance(directory, os.PathLike), f"a clash is looked up in a directory path and got {directory!r}"
    assert isinstance(prefix, str), f"a clash is looked up for a prefix string and got {prefix!r}"
    if (directory / prefix).exists():
        return prefix
    for name in sorted(all_names):
        if name.startswith(prefix + "."):
            return name
    return None


def list_dir(directory):
    assert isinstance(directory, os.PathLike), f"a directory listing reads a path and got {directory!r}"
    names = sorted(os.listdir(directory))
    files, subdirs = [], []
    for name in names:
        (subdirs if (directory / name).is_dir() else files).append(name)
    assert len(files) + len(subdirs) == len(names), f"the {len(names)} entries of {directory} split into {len(files)} files and {len(subdirs)} subdirectories"
    return files, subdirs
