#!/usr/bin/env python3
"""graphscan — measure the shell module graph (issue #136, map #133/#134).

Universe: every *.sh file under ROOT/bin, recursive — survives subdirectory
phase modules; .tpl never matches; the scanner itself is .py. A module is a
file, named by its basename; duplicate module basenames fail loudly.

Correctness requirements (each pinned by a corpus case in
test/complexity.test.mjs — they ARE the research note's §3.2 hazards):
- Comment stripping is line-wise and quote-aware: full-line comments are
  dropped, trailing `#…` is stripped — a name mentioned only in a comment is
  not a call (comment-mention).
- Function definitions follow the house prefix convention, anchored at
  column 0 (a nested, indented definition belongs to its enclosing
  function, not to the module surface):
  ^([a-z][a-z0-9]*_[a-z0-9_]+)\\s*\\(\\) on comment-stripped lines.
- Edges: (a) a module's stripped text naming another module's defined
  function (function-level resolution through the defining module);
  (b) an explicit `source` line whose path resolves to exactly one known
  module — both the quoted-$SCRIPT_DIR and the repo-relative
  line-continued idioms (source-idioms). Self-edges are excluded
  (self-edge). A function name defined by two modules is a loud failure
  naming both definitions — never guess (name-collision).

Modes:
  (default)        human table: module, LOC, fns, LOC/fn, Ca, Ce, I,
                   depends-on; summary counts; cycles
  --json           machine shape: {modules:{<name>:{path,loc,functions,
                   function_names,depth,ca,ce,instability,depends_on}},
                   edges:[[from,to],…],cycles:[…]} — depth is
                   {"loc_per_fn": <float>} when functions > 0, else
                   {"loc": <int>}
  --churn          appends the interpretive tier — per-file revisions and
                   churn/KLOC for bin/, logical_coupling pairs (≥5 shared
                   and ≥50%) from `git log --branches --tags --remotes
                   --no-merges -n 300 --name-only`. Durable refs only —
                   never other worktrees' HEADs, which peers add and remove
                   mid-run. History-shaped (note §2.4): NEVER in the
                   baseline, NEVER gated.
  --rebaseline     write .complexity-baseline.json from the current scan
                   (A3 budgets are the ceil of the current ratios; refuses
                   on cycles — A1 is zero-tolerance and unbaselined)

Stdlib only; no network. The gate (A1–A4) lives in test/complexity.test.mjs.
"""

import argparse
import json
import math
import re
import subprocess
import sys
from pathlib import Path

FUNC_DEF_RE = re.compile(r"^([a-z][a-z0-9]*_[a-z0-9_]+)\s*\(\)")
SOURCE_RE = re.compile(r"^\s*source\s+(\S+)")
GIT_HASH_RE = re.compile(r"^[0-9a-f]{7,40}$")


def die(message):
    print(f"ERROR: {message}", file=sys.stderr)
    sys.exit(1)


def quote_step(in_single, in_double, ch):
    """The quote-state machine: returns (in_single, in_double) after ch.
    A quote inside the other quote type is an ordinary character."""
    if ch == "'" and not in_double:
        return (not in_single, in_double)
    if ch == '"' and not in_single:
        return (in_single, not in_double)
    return (in_single, in_double)


def strip_comment(line):
    """Line-wise, quote-aware comment strip. Returns the stripped line, or
    None when nothing remains (blank line or full-line comment)."""
    in_single = in_double = False
    for i, ch in enumerate(line):
        in_single, in_double = quote_step(in_single, in_double, ch)
        if ch == "#" and not in_single and not in_double:
            left = line[:i].rstrip()
            return left if left.strip() else None
    return line.rstrip() if line.strip() else None


def strip_lines(text):
    """[(lineno, stripped_line)] — 1-based original numbering kept so a
    collision refusal can name both definitions exactly. Leading whitespace
    is PRESERVED: the definition regex's ^ anchors at column 0, so a nested,
    indented definition (a helper inside another function body) is not a
    module function — the prescribed baseline at 19f6341 counts only
    column-0 definitions (providerkeys 569 LOC / 8 fns → budget 72)."""
    out = []
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = strip_comment(line)
        if stripped is not None:
            out.append((lineno, stripped))
    return out


def strip_quotes(token):
    if len(token) >= 2 and token[0] == token[-1] and token[0] in "\"'":
        return token[1:-1]
    return token


def source_token_unresolvable(c):
    return not c or "$" in c or "*" in c or "{" in c


def unique_source_hit(c, rel_to_module):
    hits = [m for rel, m in sorted(rel_to_module.items()) if rel == c or rel.endswith("/" + c)]
    return hits[0] if len(hits) == 1 else None


def resolve_source(token, rel_to_module):
    """Resolve a `source` path token to a module name, or None.

    Strips surrounding quotes, removes ${VAR}/$VAR segments (both the
    `$SCRIPT_DIR/lib/b.sh` and `$PROVIDERKEYS_DIR/envcheck.sh` shapes), then
    suffix-matches the remainder against the known module paths. Only a
    UNIQUE resolution edges — ambiguity is never guessed."""
    c = strip_quotes(token.strip())
    c = re.sub(r"\$\{[^}]*\}", "", c)
    c = re.sub(r"\$[A-Za-z_][A-Za-z0-9_]*", "", c)
    c = c.strip().lstrip("/")
    if source_token_unresolvable(c):
        return None
    return unique_source_hit(c, rel_to_module)


def tarjan_scc(adj):
    """Tarjan SCC over an adjacency dict; only SCCs with more than one node
    are cycles (self-edges are already excluded at edge construction).
    Deterministic order."""
    index, low, onstack, stack, sccs = {}, {}, set(), [], []
    counter = [0]

    def strongconnect(v):
        index[v] = low[v] = counter[0]
        counter[0] += 1
        stack.append(v)
        onstack.add(v)
        for w in sorted(adj.get(v, ())):
            if w not in index:
                strongconnect(w)
                low[v] = min(low[v], low[w])
            elif w in onstack:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            scc = pop_scc(stack, onstack, v)
            if len(scc) > 1:
                sccs.append(sorted(scc))

    sys.setrecursionlimit(max(10000, len(adj) * 10))
    for v in sorted(adj):
        if v not in index:
            strongconnect(v)
    return sorted(sccs)


def pop_scc(stack, onstack, v):
    scc = []
    while True:
        w = stack.pop()
        onstack.discard(w)
        scc.append(w)
        if w == v:
            break
    return scc


def find_cycles(edges):
    adj = {}
    for a, b in edges:
        adj.setdefault(a, set()).add(b)
    return sorted(tarjan_scc(adj))


def scan_modules(root):
    """Directory walk and the single I/O pass over the universe: each module
    file is read exactly once here and indexed (loc + stripped lines); the
    analysis steps below never touch the filesystem."""
    bindir = root / "bin"
    if not bindir.is_dir():
        die(f"no bin/ directory under {root} — the universe is bin/**/*.sh")
    rel_to_module = {}
    modules = {}
    for p in sorted(bindir.rglob("*.sh")):
        rel = p.relative_to(root).as_posix()
        name = p.stem
        if name in modules:
            die(
                f"module name '{name}' is ambiguous — {modules[name]['path']} and {rel} "
                "share a basename; module identity must be unique"
            )
        text = p.read_text()
        modules[name] = {
            "path": rel,
            "loc": len(text.splitlines()),
            "stripped": strip_lines(text),
        }
        rel_to_module[rel] = name
    return modules, rel_to_module


def scan_functions(modules):
    owners = {}
    for name, meta in modules.items():
        meta["function_names"] = []
        for lineno, line in meta["stripped"]:
            m = FUNC_DEF_RE.match(line)
            if not m:
                continue
            fn = m.group(1)
            if fn in owners:
                other_name, other_path, other_line = owners[fn]
                die(
                    f"function '{fn}' is defined in both {other_path}:{other_line} and "
                    f"{meta['path']}:{lineno} — loud failure, never guess (name-collision)"
                )
            owners[fn] = (name, meta["path"], lineno)
            meta["function_names"].append(fn)
    return owners


def call_edges(name, text, owners):
    out = set()
    for fn, (owner, _p, _l) in owners.items():
        if owner == name or not re.search(rf"\b{re.escape(fn)}\b", text):
            continue
        out.add((name, owner))
    return out


def source_edges(name, stripped, rel_to_module):
    out = set()
    for _, line in stripped:
        m = SOURCE_RE.match(line)
        if not m:
            continue
        target = resolve_source(m.group(1), rel_to_module)
        if not target or target == name:
            continue
        out.add((name, target))
    return out


def scan_edges(modules, owners, rel_to_module):
    edges = set()
    for name, meta in modules.items():
        text = "\n".join(line for _, line in meta["stripped"])
        edges.update(call_edges(name, text, owners))
        edges.update(source_edges(name, meta["stripped"], rel_to_module))
    return sorted(edges)


def scan_metrics(modules, edges):
    ca, ce = {}, {}
    for a, b in edges:
        ce[a] = ce.get(a, 0) + 1
        ca[b] = ca.get(b, 0) + 1
    for name, meta in modules.items():
        c, e = ca.get(name, 0), ce.get(name, 0)
        if meta["function_names"]:
            depth = {"loc_per_fn": meta["loc"] / len(meta["function_names"])}
        else:
            depth = {"loc": meta["loc"]}
        meta.update(
            {
                "functions": len(meta["function_names"]),
                "depth": depth,
                "ca": c,
                "ce": e,
                "instability": (e / (c + e)) if (c + e) else 0.0,
                "depends_on": sorted({b for a, b in edges if a == name}),
            }
        )
        for key in ("stripped",):
            del meta[key]


def scan(root):
    root = root.resolve()
    modules, rel_to_module = scan_modules(root)
    owners = scan_functions(modules)
    edges = scan_edges(modules, owners, rel_to_module)
    scan_metrics(modules, edges)
    return {
        "modules": {name: modules[name] for name in sorted(modules)},
        "edges": [list(e) for e in edges],
        "cycles": find_cycles(edges),
    }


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


def build_baseline(scan_result):
    if scan_result["cycles"]:
        die(
            "refusing to rebaseline: the graph has cycles "
            f"({'; '.join(' → '.join(s) for s in scan_result['cycles'])}) — "
            "A1 is zero-tolerance and unbaselined; break the cycle first"
        )
    a2 = {name: m["ce"] for name, m in scan_result["modules"].items()}
    a3 = {}
    for name, m in scan_result["modules"].items():
        depth = m["depth"]
        if "loc_per_fn" in depth:
            a3[name] = {"loc_per_fn": math.ceil(depth["loc_per_fn"])}
        else:
            a3[name] = {"loc": depth["loc"]}
    return {
        "rules": {
            "A1_cycles": scan_result["cycles"],
            "A2_fanout": a2,
            "A3_depth": a3,
            "A4_edges": scan_result["edges"],
        }
    }


def print_table(scan_result):
    mods = scan_result["modules"]
    width = max([len("module")] + [len(n) for n in mods])
    header = (
        f"{'module':<{width}}  {'LOC':>5}  {'fns':>3}  {'LOC/fn':>7}  "
        f"{'Ca':>3}  {'Ce':>3}  {'I':>5}  depends-on"
    )
    print(header)
    for name, m in mods.items():
        depth = m["depth"]
        loPFN = f"{depth['loc_per_fn']:.1f}" if "loc_per_fn" in depth else "—"
        inst = f"{m['instability']:.2f}"
        deps = ", ".join(m["depends_on"]) if m["depends_on"] else "—"
        print(
            f"{name:<{width}}  {m['loc']:>5}  {m['functions']:>3}  {loPFN:>7}  "
            f"{m['ca']:>3}  {m['ce']:>3}  {inst:>5}  {deps}"
        )
    total_fns = sum(m["functions"] for m in mods.values())
    if scan_result["cycles"]:
        cyc = "; ".join(" → ".join(s) for s in scan_result["cycles"])
    else:
        cyc = "none"
    print(
        f"nodes={len(mods)} · functions={total_fns} · "
        f"module-edges={len(scan_result['edges'])} · cycles: {cyc}"
    )
    print("(intermediate, interpretive tiers live in --churn; the gate lives in test/complexity.test.mjs)")


def write_baseline_file(root, scan_result):
    baseline_path = root / ".complexity-baseline.json"
    baseline_path.write_text(json.dumps(build_baseline(scan_result), indent=2) + "\n")
    print(f"baseline written: {baseline_path} ({len(scan_result['modules'])} modules, {len(scan_result['edges'])} edges)")


def append_churn_tier(root, scan_result):
    churn, coupling = collect_churn(root, scan_result)
    scan_result["churn"] = churn
    scan_result["logical_coupling"] = coupling


def print_churn_summary(scan_result):
    if "churn" not in scan_result:
        return
    churn = scan_result["churn"]
    top = sorted(churn.items(), key=lambda kv: (-kv[1]["revisions"], kv[0]))[:6]
    print("churn top-6 (interpretive — never gated):")
    for f, entry in top:
        k = entry.get("churn_per_kloc")
        print(f"  {f}: {entry['revisions']} revisions" + (f", {k}/KLOC" if k is not None else ""))
    coupling = scan_result.get("logical_coupling")
    if coupling:
        print("logical coupling (interpretive — never gated):")
        for c in coupling[:6]:
            print(f"  {c['files'][0]} ↔ {c['files'][1]}: {c['shared']} shared revisions ({c['pct']:.0%})")


def main():
    ap = argparse.ArgumentParser(add_help=True, description=__doc__.splitlines()[0])
    ap.add_argument("root", nargs="?", default=".", help="repo root (universe: <root>/bin/**/*.sh)")
    ap.add_argument("--json", action="store_true", help="machine-readable scan shape")
    ap.add_argument("--churn", action="store_true", help="append the interpretive history tier")
    ap.add_argument("--rebaseline", action="store_true", help="write .complexity-baseline.json")
    args = ap.parse_args()

    root = Path(args.root)
    if args.rebaseline and args.churn:
        die("--rebaseline never records churn (note §2.4: history-shaped, unratchetable)")

    scan_result = scan(root)

    if args.rebaseline:
        write_baseline_file(root, scan_result)
        return

    if args.churn:
        append_churn_tier(root, scan_result)

    if args.json:
        print(json.dumps(scan_result, indent=2))
        return

    print_table(scan_result)
    print_churn_summary(scan_result)


if __name__ == "__main__":
    main()
