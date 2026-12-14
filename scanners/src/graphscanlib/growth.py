"""The weekly growth audit: modules (present at the window's start) whose fan-out (Ce) rose by GROWTH_K or
more over WINDOW_DAYS, or crossed the 90th percentile in that time."""

import json
import math

from . import gitbase
from .scan import scan

GROWTH_K = 3
WINDOW_DAYS = 30


def p90(values):
    assert isinstance(values, list), f"the 90th percentile ranks the fan-out counts of one scan's modules and got {type(values).__name__} — sorting anything else mixes types and the percentile comes back as a comparison error instead of a rank"
    assert all(isinstance(count, int) for count in values), f"the percentile is ranked over whole fan-out counts and {[count for count in values if not isinstance(count, int)]} is not one — a fractional Ce would rank a module above one it is not above"
    ordered = sorted(values)
    cut = max(math.ceil(0.9 * len(ordered)) - 1, 0)
    assert not ordered or 0 <= cut < len(ordered), f"the 90th percentile is one of the {len(ordered)} fan-out counts it ranked, and the rank came out at {cut} — an index outside the list raises instead of naming a module's fan-out"
    return ordered[cut]


def flag_growth(before, now):
    assert isinstance(before, dict) and isinstance(now, dict), f"the growth audit compares two scans' module tables — the window's start and the tree as it stands — and got {type(before).__name__} and {type(now).__name__} — with anything else here every module reads as new and nothing is flagged"
    cut = p90([m["ce"] for m in now.values()])
    out = []
    for name, m in sorted(now.items()):
        if name not in before:
            continue
        old = before[name]["ce"]
        rose = m["ce"] - old >= GROWTH_K
        crossed = old < cut <= m["ce"]
        if rose or crossed:
            out.append({"module": name, "before": old, "now": m["ce"], "rose": rose, "crossed_p90": crossed, "p90": cut})
    assert all(entry["rose"] or entry["crossed_p90"] for entry in out), f"the audit flags a module only when its fan-out rose by {GROWTH_K} or more or crossed the 90th percentile of {cut}, and {[entry['module'] for entry in out if not entry['rose'] and not entry['crossed_p90']]} met neither — a module flagged for neither would put a growth finding on a module that did not grow"
    return out


def run_growth(root, as_json=False):
    r = gitbase.gitProcess(root, ["rev-list", "-1", f"--before={WINDOW_DAYS} days ago", "HEAD"])
    rev = r.stdout.strip()
    if r.returncode != 0 or not rev:
        return 2, [f"INFRA ERROR: no commit older than {WINDOW_DAYS} days in this checkout — fetch full history"]
    copy = gitbase.export_paths(root, rev, ["bin"])
    if copy is None:
        return 2, [f"INFRA ERROR: cannot export bin/ at {rev}"]
    before = scan(copy)["modules"]
    now = scan(root)["modules"]
    flagged = flag_growth(before, now)
    assert len(flagged) <= len(now), f"the audit names one line per module of the {len(now)} the tree holds today, and it flagged {len(flagged)} — a module flagged twice would report the same growth twice"
    code = 1 if flagged else 0
    lines = [json.dumps(flagged)] if as_json else [
        f"growth: {f['module']} Ce {f['before']} → {f['now']} over {WINDOW_DAYS} days"
        + (f", crossed the 90th percentile ({f['p90']})" if f["crossed_p90"] else "")
        for f in flagged
    ]
    assert bool(flagged) == (code == 1), f"the growth audit exits 1 exactly when it flagged growth over {WINDOW_DAYS} days, and it flagged {[f['module'] for f in flagged]} while returning {code} — a caller reading the code would treat a flagged tree as clean"
    return code, lines
