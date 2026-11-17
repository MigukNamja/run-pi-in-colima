import os

MIN_FILES = 5


def tokens_of(name):
    return name.split("-")


def candidate_prefixes(names):
    counts = {}
    for name in names:
        parts = tokens_of(name)
        for size in range(1, len(parts)):
            counts.setdefault("-".join(parts[:size]), []).append(name)
    return counts


def best_prefix(names, floor):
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
    return prefix, sorted(counts[prefix])


def group_names(names, floor=None):
    remaining = sorted(name for name in names if not name.startswith(".") and "-" in name)
    groups = []
    while True:
        found = best_prefix(remaining, floor)
        if found is None:
            return groups
        prefix, files = found
        groups.append((prefix, files))
        taken = set(files)
        remaining = [name for name in remaining if name not in taken]


def clash_for(directory, prefix, all_names):
    if (directory / prefix).exists():
        return prefix
    for name in sorted(all_names):
        if name.startswith(prefix + "."):
            return name
    return None


def list_dir(directory):
    files, subdirs = [], []
    for name in sorted(os.listdir(directory)):
        (subdirs if (directory / name).is_dir() else files).append(name)
    return files, subdirs
