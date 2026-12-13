"""The diff-against-base rules: existing echelons keep their relative order
and the upward-edge baseline only loses entries. Pure over the head tree's
two files plus the merge-base's copies, so the base ref's own copy of this
module can judge a working tree that rewrote the checker."""

import json

from . import gitbase
from .echelon import BASELINE, MANIFEST, load_manifest, load_upward


def base_state(root, base):
    text = gitbase.show(root, base, MANIFEST)
    ech = json.loads(text)["echelons"] if text else None
    assert ech is None or isinstance(ech, dict), f"the order rules compare every module's echelon against the base's at {base}, and {MANIFEST} there read as {type(ech).__name__} — with anything else here a module is compared against a character and moved or not moved at random"
    btext = gitbase.show(root, base, BASELINE)
    up = None
    if btext:
        rules = json.loads(btext)["rules"]
        if "A4_upward_edges" in rules:
            up = {tuple(e) for e in rules["A4_upward_edges"]}
    assert up is None or all(len(edge) == 2 for edge in up), f"the shrink-only rule compares against the base's upward edges as pairs, and {[edge for edge in up if len(edge) != 2]} in {BASELINE} at {base} is not one — a one-name entry is no edge any scan reports, so the real one beside it would read as grown"
    return ech, up


def flipped_pairs(base_ech, head_ech, back):
    assert isinstance(back, dict), f"the order rules read every module's base echelon through its rename and got {type(back).__name__} where the {len(back)} renames live — a module the diff renamed would be looked up under its new name, miss, and be judged against a base echelon it never had"
    names = sorted(n for n in head_ech if back.get(n, n) in base_ech)
    pairs = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            ba, bb = base_ech[back.get(a, a)], base_ech[back.get(b, b)]
            if (ba > bb) - (ba < bb) != (head_ech[a] > head_ech[b]) - (head_ech[a] < head_ech[b]):
                pairs.append((a, b))
    assert all(a < b for a, b in pairs), f"a flipped pair is reported once, in name order, and {[pair for pair in pairs if pair[0] >= pair[1]]} is not — the same move reported in both directions would charge a module for changes it made once"
    return pairs


def order_findings(base_ech, head_ech, back):
    assert isinstance(head_ech, dict), f"the order findings blame the modules of the head manifest, and got {type(head_ech).__name__} where {MANIFEST}'s entries live — with anything else here the worst module is picked out of nothing and every order move goes unreported"
    pairs = flipped_pairs(base_ech, head_ech, back)
    out, culprits = [], set()
    while pairs:
        counts = {}
        for a, b in pairs:
            counts[a] = counts.get(a, 0) + 1
            counts[b] = counts.get(b, 0) + 1
        worst = max(sorted(counts), key=lambda n: (counts[n], head_ech[n] != base_ech[back.get(n, n)]))
        culprits.add(worst)
        old = back.get(worst, worst)
        renamed = f" (renamed from {old})" if old != worst else ""
        out.append(
            f"echelon order: {worst}{renamed} moved from {base_ech[old]} to {head_ech[worst]}, changing its order against {counts[worst]} existing module(s) — "
            f"restore {base_ech[old]} or any value keeping its place; relabelling must keep the order, and reordering existing modules is the human escalation"
        )
        pairs = [p for p in pairs if worst not in p]
    assert len(out) == len(culprits), f"one finding and one culprit per module the order rule blames, and the {len(out)} findings it wrote name {len(culprits)} distinct modules — a module blamed twice would be asked to restore the same echelon twice, and one left out of the culprit set would be reported without being charged"
    return out, culprits


def baseline_growth(root, base_up, back):
    head = load_upward(root)
    assert isinstance(head, set), f"the shrink-only rule reads the head tree's upward edges as a set of pairs and got {type(head).__name__} — with anything else here the base's entries are compared against nothing and every edge reads as new to the baseline"
    found = [
        f"baseline grew: [\"{a}\", \"{b}\"] is new in A4_upward_edges of {BASELINE} — delete the line and fix the edge; the baseline only loses entries"
        for a, b in sorted(head)
        if (back.get(a, a), back.get(b, b)) not in base_up
    ] if base_up is not None else []
    assert len(found) <= len(head), f"the shrink-only rule reports at most one line per upward edge of the {len(head)} the head tree carries, and it reported {len(found)} — an edge named twice would ask the operator to delete the same baseline line twice"
    return found


def tamper_check(root, base):
    base_ech, base_up = base_state(root, base)
    if base_ech is None:
        return [], set(), [f"tamper: the base has no {MANIFEST} — bootstrap landing, diff checks skipped"]
    head_ech = load_manifest(root)
    back = {new: old for new, old in gitbase.renames(root, base).items() if new not in base_ech and old in base_ech}
    findings, culprits = order_findings(base_ech, head_ech, back)
    findings += baseline_growth(root, base_up, back)
    assert culprits.issubset(set(head_ech)), f"a module the tamper check blames for a moved echelon is one the head manifest carries, and {[name for name in sorted(culprits) if name not in head_ech]} is not — the operator would be told to restore an echelon for a module that is not in {MANIFEST}"
    assert all(line.startswith(("echelon order:", "baseline grew:")) for line in findings), f"every finding the tamper check reports carries its own rule label, and {[line for line in findings if not line.startswith(('echelon order:', 'baseline grew:'))]} does not — the gate prints the range rule's findings beside these, and an unlabelled line reads as theirs"
    return findings, culprits, ["tamper: base-ref checker compared the echelons and the baseline against the merge-base"]
