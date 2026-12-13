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
    assert isinstance(text, str), f"parse_tamper_output reads the base ref's checker's output and got {type(text).__name__} — a report that is not text splits into no lines, and the diff rules come back as no findings at all"
    findings = [l[8:] for l in text.splitlines() if l.startswith("FINDING ")]
    culprits = {l[8:] for l in text.splitlines() if l.startswith("CULPRIT ")}
    notes = [l[5:] for l in text.splitlines() if l.startswith("NOTE ")]
    assert all(line != "" for line in findings), f"every FINDING line the base checker wrote carries a finding, and {[line for line in findings if line == '']} does not — an empty finding printed beside the working tree's own would read as a fault the operator cannot see"
    return findings, culprits, notes


def run_base_checker(root, base):
    assert isinstance(base, str), f"the base checker runs against the merge-base {base!r} and only a ref git can resolve exports the base tree — anything else here exports nothing, and the diff rules fall back to the working tree's own checker"
    copy = gitbase.export_paths(root, base, BASE_CHECKER)
    if copy is None or not (copy / "scanners/src/graphscanlib/tamper.py").is_file():
        verdict = tamper_check(root, base)
    else:
        command = [sys.executable, str(copy / "scanners/src/graphscan.py"), str(root), "--tamper-check", "--base", base]
        r = subprocess.run(command, capture_output=True, text=True)
        if r.returncode not in (0, 1):
            raise RuntimeError(
                f"the base-ref checker at {base} exited {r.returncode}, neither 0 (clean) nor 1 (findings):"
                f" {r.stderr.strip()[-300:]}"
                f" — the working tree's own copy is no substitute, so the diff rules go unjudged;"
                f" re-run the command below to see the whole failure: {shlex.join(command)}"
            )
        verdict = parse_tamper_output(r.stdout)
    assert len(verdict) == 3 and all(isinstance(part, (list, set)) for part in verdict), f"the base checker hands back the findings, the culprits and the notes it judged for {base}, and it returned {verdict!r} — run_gate unpacks three parts of it, and a part that is text would iterate characters instead of naming modules"
    return verdict


def growth_notes(root, base, current):
    assert isinstance(current["modules"], dict), f"growth compares the base tree's fan-out against the scan of the tree as it stands and got {type(current['modules']).__name__} where the {len(current['modules'])} modules live — with anything else here every growth line is skipped and a rising fan-out is logged nowhere"
    copy = gitbase.export_paths(root, base, ["bin"])
    if copy is None:
        return []
    before = scan(copy)["modules"]
    out = [
        f"growth: {n} Ce {before[n]['ce']} → {m['ce']} (logged, nothing to do)"
        for n, m in current["modules"].items()
        if n in before and m["ce"] > before[n]["ce"]
    ]
    assert all(line.startswith("growth:") for line in out), f"every note growth writes carries its own label, and {[line for line in out if not line.startswith('growth:')]} does not — run_gate prints the tamper rule's notes beside these, and an unlabelled line reads as theirs"
    return out


def infra(message):
    assert isinstance(message, str), f"the infra verdict carries one line the runner reads as an environment fault and was handed {message!r} of type {type(message).__name__} — a message that is not text raises inside the join instead of stopping the gate"
    assert message.strip() != "", f"the gate stops on the infra line {message!r} and says nothing about which tree or base ref it stopped on — an operator reading 'INFRA ERROR:' alone cannot tell a missing merge-base from a base checker that would not run"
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
    code = 1 if findings else 0
    lines = [f"FINDING {f}" for f in findings] + [f"# {n}" for n in notes]
    assert bool(findings) == (code == 1), f"the gate exits 1 exactly when it found something to fix over {root}, and it found {len(findings)} while returning {code} — a caller reading the code would treat a refused tree as clean"
    assert len(lines) == len(findings) + len(notes), f"the gate reports every finding and every note it gathered over {root}, and {len(findings)} findings plus {len(notes)} notes came back as {len(lines)} lines — a skipped base-ref note would hide that the diff rules never ran"
    return code, lines
