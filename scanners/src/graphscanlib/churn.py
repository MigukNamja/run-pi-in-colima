"""The interpretive churn tier (note §2.4): read-only git history, never
baselined, never gated."""

import re
import subprocess

from .lex import GIT_HASH_RE, die


def churn_register(files, revisions, shared_pairs):
    binfiles = sorted({f for f in files if f.startswith("bin/") and f.endswith(".sh")})
    for f in binfiles:
        revisions[f] = revisions.get(f, 0) + 1
    for i, a in enumerate(binfiles):
        for b in binfiles[i + 1 :]:
            key = (a, b)
            shared_pairs[key] = shared_pairs.get(key, 0) + 1


def churn_revisions(stdout):
    revisions, shared_pairs, current_files = {}, {}, None
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        if GIT_HASH_RE.match(line):
            if current_files is not None:
                churn_register(current_files, revisions, shared_pairs)
            current_files = []
        elif current_files is not None:
            current_files.append(line)
    if current_files is not None:
        churn_register(current_files, revisions, shared_pairs)
    return revisions, shared_pairs


def churn_coupling(revisions, shared_pairs):
    coupling = []
    for (a, b), shared in shared_pairs.items():
        floor = min(revisions.get(a, 0), revisions.get(b, 0))
        if shared >= 5 and floor > 0 and shared / floor >= 0.5:
            coupling.append({"files": [a, b], "shared": shared, "pct": round(shared / floor, 2)})
    coupling.sort(key=lambda c: (-c["shared"], c["files"]))
    return coupling


def collect_churn(root, scan_result):
    """The interpretive tier (note §2.4): per-file revisions and churn/KLOC
    for bin/, logical_coupling pairs (≥5 shared AND ≥50%). Read-only git
    history; never baselined, never gated. Reuses the caller's scan for LOC —
    the modules were already read once."""
    try:
        proc = subprocess.run(
            ["git", "log", "--branches", "--tags", "--remotes", "--no-merges", "-n", "300", "--name-only", "--format=%h"],
            cwd=root,
            capture_output=True,
            text=True,
        )
    except OSError as exc:
        die(f"--churn needs git history: {exc}")
    if proc.returncode != 0:
        die(f"--churn needs git history: git log failed: {proc.stderr.strip()}")
    revisions, shared_pairs = churn_revisions(proc.stdout)

    locs = {m["path"]: m["loc"] for m in scan_result["modules"].values()}
    churn = {}
    for f in sorted(revisions):
        entry = {"revisions": revisions[f]}
        if f in locs and locs[f] > 0:
            entry["churn_per_kloc"] = round(revisions[f] / (locs[f] / 1000), 1)
        churn[f] = entry
    return churn, churn_coupling(revisions, shared_pairs)
