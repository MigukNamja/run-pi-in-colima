"""The interpretive churn tier (note §2.4): read-only git history, never
baselined, never gated."""

import re
import subprocess

from .lex import GIT_HASH_RE, raise_graph_fault


def churn_register(files, revisions, shared_pairs):
    assert isinstance(files, list), f"churn_register tallies the paths of one revision and got {type(files).__name__} where the changed paths live — iterating anything else tallies characters, and every bin/ script would count as its own file"
    binfiles = sorted({f for f in files if f.startswith("bin/") and f.endswith(".sh")})
    for f in binfiles:
        revisions[f] = revisions.get(f, 0) + 1
    for i, a in enumerate(binfiles):
        for b in binfiles[i + 1 :]:
            key = (a, b)
            shared_pairs[key] = shared_pairs.get(key, 0) + 1
    assert all(a.startswith("bin/") and b.startswith("bin/") for a, b in shared_pairs), f"the coupling pairs churn_register paired up name shell scripts under bin/, and {[pair for pair in shared_pairs if not pair[0].startswith('bin/') or not pair[1].startswith('bin/')]} does not — pairing over the whole revision instead of the bin/ files would report a coupling between files the churn tier never counts"


def churn_revisions(stdout):
    assert isinstance(stdout, str), f"churn_revisions reads the output of 'git log --name-only' and got {type(stdout).__name__} — a log that is not text splits into no lines, and every module would be reported with zero revisions"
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
    assert all(count > 0 for count in revisions.values()), f"every file churn_revisions counted carries at least the revision that named it, and {[path for path, count in revisions.items() if count <= 0]} was counted at zero — a file read as untouched drops out of the churn ranking that was asked for"
    return revisions, shared_pairs


def churn_coupling(revisions, shared_pairs):
    assert isinstance(shared_pairs, dict), f"churn_coupling reads the shared-revision pairs churn_revisions tallied and got {type(shared_pairs).__name__} — with anything else here no pair is read and the interpretive tier reports no coupling at all"
    coupling = []
    for (a, b), shared in shared_pairs.items():
        floor = min(revisions.get(a, 0), revisions.get(b, 0))
        if shared >= 5 and floor > 0 and shared / floor >= 0.5:
            coupling.append({"files": [a, b], "shared": shared, "pct": round(shared / floor, 2)})
    coupling.sort(key=lambda c: (-c["shared"], c["files"]))
    assert all(entry["shared"] >= 5 and entry["pct"] >= 0.5 for entry in coupling), f"a coupling is reported only at five shared revisions or more and half or more of the quieter file, and {[entry for entry in coupling if entry['shared'] < 5 or entry['pct'] < 0.5]} was reported anyway — a weaker pair would read as two modules that move together"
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
        raise_graph_fault(f"--churn needs git history: {exc}")
    if proc.returncode != 0:
        raise_graph_fault(f"--churn needs git history: git log failed: {proc.stderr.strip()}")
    revisions, shared_pairs = churn_revisions(proc.stdout)
    locs = {m["path"]: m["loc"] for m in scan_result["modules"].values()}
    churn = {}
    for f in sorted(revisions):
        entry = {"revisions": revisions[f]}
        if f in locs and locs[f] > 0:
            entry["churn_per_kloc"] = round(revisions[f] / (locs[f] / 1000), 1)
        churn[f] = entry
    assert all(entry["revisions"] > 0 for entry in churn.values()), f"every file the churn tier records carries at least the revision that touched it, and {[path for path, entry in churn.items() if entry['revisions'] < 1]} was recorded at zero — a file read as untouched drops out of the top six the report prints"
    assert all("churn_per_kloc" in churn[path] or locs.get(path, 0) == 0 for path in churn), f"a churn/KLOC ratio is reported only where the caller's scan carries a line count for the file, and {[path for path in churn if 'churn_per_kloc' not in churn[path] and locs.get(path, 0) != 0]} came in without one while its lines of code were known — a ratio missing where it is owed reads as a file that never moves"
    return churn, churn_coupling(revisions, shared_pairs)
