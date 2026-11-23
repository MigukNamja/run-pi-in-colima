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
    btext = gitbase.show(root, base, BASELINE)
    up = None
    if btext:
        rules = json.loads(btext)["rules"]
        if "A4_upward_edges" in rules:
            up = {tuple(e) for e in rules["A4_upward_edges"]}
    return ech, up


def flipped_pairs(base_ech, head_ech, back):
    names = sorted(n for n in head_ech if back.get(n, n) in base_ech)
    pairs = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            ba, bb = base_ech[back.get(a, a)], base_ech[back.get(b, b)]
            if (ba > bb) - (ba < bb) != (head_ech[a] > head_ech[b]) - (head_ech[a] < head_ech[b]):
                pairs.append((a, b))
    return pairs


def order_findings(base_ech, head_ech, back):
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
    return out, culprits


def baseline_growth(root, base_up, back):
    head = load_upward(root)
    return [
        f"baseline grew: [\"{a}\", \"{b}\"] is new in A4_upward_edges of {BASELINE} — delete the line and fix the edge; the baseline only loses entries"
        for a, b in sorted(head)
        if (back.get(a, a), back.get(b, b)) not in base_up
    ] if base_up is not None else []


def tamper_check(root, base):
    base_ech, base_up = base_state(root, base)
    if base_ech is None:
        return [], set(), [f"tamper: the base has no {MANIFEST} — bootstrap landing, diff checks skipped"]
    head_ech = load_manifest(root)
    back = {new: old for new, old in gitbase.renames(root, base).items() if new not in base_ech and old in base_ech}
    findings, culprits = order_findings(base_ech, head_ech, back)
    findings += baseline_growth(root, base_up, back)
    return findings, culprits, ["tamper: base-ref checker compared the echelons and the baseline against the merge-base"]
