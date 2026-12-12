"""The echelon gate: exit 0 clean, 1 findings, 2 infra error (an unresolvable
merge-base or a base checker that could not run) — the runner treats 2 as
an environment fault, not a failed iteration."""

import shlex
import subprocess
import sys

from . import gitbase
from .echelon import ceiling_findings, coverage_findings, edge_findings, load_manifest, load_upward, range_findings
from .scan import scan
from .tamper import base_state, tamper_check

BASE_CHECKER = ["scanners/src/graphscan.py", "scanners/src/graphscanlib"]


def parse_tamper_output(text):
    findings = [l[8:] for l in text.splitlines() if l.startswith("FINDING ")]
    culprits = {l[8:] for l in text.splitlines() if l.startswith("CULPRIT ")}
    notes = [l[5:] for l in text.splitlines() if l.startswith("NOTE ")]
    return findings, culprits, notes


def run_base_checker(root, base):
    copy = gitbase.export_paths(root, base, BASE_CHECKER)
    if copy is None or not (copy / "scanners/src/graphscanlib/tamper.py").is_file():
        return tamper_check(root, base)
    command = [sys.executable, str(copy / "scanners/src/graphscan.py"), str(root), "--tamper-check", "--base", base]
    r = subprocess.run(command, capture_output=True, text=True)
    if r.returncode not in (0, 1):
        raise RuntimeError(
            f"the base-ref checker at {base} exited {r.returncode}, neither 0 (clean) nor 1 (findings):"
            f" {r.stderr.strip()[-300:]}"
            f" — the working tree's own copy is no substitute, so the diff rules go unjudged;"
            f" re-run the command below to see the whole failure: {shlex.join(command)}"
        )
    return parse_tamper_output(r.stdout)


def growth_notes(root, base, current):
    copy = gitbase.export_paths(root, base, ["bin"])
    if copy is None:
        return []
    before = scan(copy)["modules"]
    return [
        f"growth: {n} Ce {before[n]['ce']} → {m['ce']} (logged, nothing to do)"
        for n, m in current["modules"].items()
        if n in before and m["ce"] > before[n]["ce"]
    ]


def infra(message):
    return 2, [f"INFRA ERROR: {message}"]


def run_gate(root, base_ref):
    current = scan(root)
    ech = load_manifest(root)
    findings, notes = [], []
    base = None
    if base_ref:
        base = gitbase.merge_base(root, base_ref)
        if base is None:
            return infra(f"no merge-base between {base_ref} and HEAD — the tamper check cannot run; fetch the base ref")
    covered, bad = coverage_findings(current, ech)
    findings += covered
    if base:
        try:
            tfind, culprits, tnotes = run_base_checker(root, base)
        except RuntimeError as e:
            return infra(str(e))
        base_ech, _ = base_state(root, base)
        names = set(base_ech or ech)
        rfind, rbad = range_findings(current, ech, names, gitbase.renames(root, base)) if base_ech else ([], set())
        findings += tfind + rfind
        bad |= culprits | rbad
        notes += tnotes + growth_notes(root, base, current)
    else:
        notes.append("tamper: no base ref (set VERIFY_BASE or pass --base) — diff checks skipped")
    findings += edge_findings(current, ech, load_upward(root), bad)
    findings += ceiling_findings(current)
    return (1 if findings else 0), [f"FINDING {f}" for f in findings] + [f"# {n}" for n in notes]
