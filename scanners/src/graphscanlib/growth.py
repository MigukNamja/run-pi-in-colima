"""The weekly growth audit: modules (present at the window's start) whose fan-out (Ce) rose by GROWTH_K or
more over WINDOW_DAYS, or crossed the 90th percentile in that time."""

import json
import math

from . import gitbase
from .scan import scan

GROWTH_K = 3
WINDOW_DAYS = 30


def p90(values):
    ordered = sorted(values)
    return ordered[max(math.ceil(0.9 * len(ordered)) - 1, 0)]


def flag_growth(before, now, k=GROWTH_K):
    cut = p90([m["ce"] for m in now.values()])
    out = []
    for name, m in sorted(now.items()):
        if name not in before:
            continue
        old = before[name]["ce"]
        rose = m["ce"] - old >= k
        crossed = old < cut <= m["ce"]
        if rose or crossed:
            out.append({"module": name, "before": old, "now": m["ce"], "rose": rose, "crossed_p90": crossed, "p90": cut})
    return out


def run_growth(root, as_json=False):
    r = gitbase.git(root, "rev-list", "-1", f"--before={WINDOW_DAYS} days ago", "HEAD")
    rev = r.stdout.strip()
    if r.returncode != 0 or not rev:
        return 2, [f"INFRA ERROR: no commit older than {WINDOW_DAYS} days in this checkout — fetch full history"]
    copy = gitbase.export_paths(root, rev, ["bin"])
    if copy is None:
        return 2, [f"INFRA ERROR: cannot export bin/ at {rev}"]
    flagged = flag_growth(scan(copy)["modules"], scan(root)["modules"])
    if as_json:
        return (1 if flagged else 0), [json.dumps(flagged)]
    lines = [
        f"growth: {f['module']} Ce {f['before']} → {f['now']} over {WINDOW_DAYS} days"
        + (f", crossed the 90th percentile ({f['p90']})" if f["crossed_p90"] else "")
        for f in flagged
    ]
    return (1 if flagged else 0), lines
