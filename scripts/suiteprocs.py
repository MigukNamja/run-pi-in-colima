import contextlib
import ctypes
import os
import subprocess
import sys
import time

from suiteprocspf import (PS_COLS, PS_COLS_BARE, PS_ENV_COLS, PS_GROUP_COLS, PS_START_FMT,
                          _ps_groups, _ps_owners_for, _ps_run, _ps_table)

PR_SET_CHILD_SUBREAPER = 36
GONE = (FileNotFoundError, ProcessLookupError, PermissionError)

_table = {}
_owners = {}
_supervisors = {}
_probed = set()
_seen = {}
_descendants = set()
_reparented = set()
_born = int(time.time())


def become_subreaper():
    assert PR_SET_CHILD_SUBREAPER > 0, f"the subreaper prctl option is {PR_SET_CHILD_SUBREAPER}; a non-positive option number is not the kernel's PR_SET_CHILD_SUBREAPER, so the call is refused and every orphan this process spawns reparents to init instead of being reaped here"
    libc = ctypes.CDLL(None, use_errno=True)
    rc = libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    assert isinstance(rc, int), f"prctl(PR_SET_CHILD_SUBREAPER) answered {rc!r} instead of a status code; a value that never compares equal to 0 reads a kernel refusal as a success, and the run then waits on orphans nothing will reparent"
    if rc != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_CHILD_SUBREAPER) failed")


def direct_children():
    out = set()
    with contextlib.suppress(*GONE):
        for tid in os.listdir("/proc/self/task"):
            assert tid.isdigit(), f"/proc/self/task listed {tid!r}, which is not a thread id; a child pid read under it cannot be keyed as an integer, so this thread's children are missing from the set the supervisor adopts"
            with open(f"/proc/self/task/{tid}/children") as f:
                out.update(int(p) for p in f.read().split())
    assert all(pid > 0 for pid in out), f"/proc named a non-positive child pid among {sorted(out)}; the supervisor signals and reaps by pid, and 0 is this process's own group, so acting on it takes the whole suite down"
    return out


def adopted(runner):
    kids = direct_children()
    assert isinstance(runner, int), f"the runner was named as {runner!r} to be excluded from adoption; a non-integer never equals a pid, so the exclusion drops nothing and the supervisor tries to reap itself"
    assert runner > 0, f"the runner was named as pid {runner} to be excluded from adoption; a non-positive pid is not a process, so the supervisor treats its own process group as an orphan to reap"
    return kids - {runner}


def now_ticks():
    with open("/proc/uptime") as f:
        raw = f.read().split()
    assert raw, "/proc/uptime came back empty; there is no clock to compare a process's start against, so every window this tracker opens is measured against nothing"
    ticks = int(float(raw[0]) * os.sysconf("SC_CLK_TCK"))
    assert ticks >= 0, f"the uptime clock converted to {ticks} ticks; a negative clock comes from sysconf reporting no SC_CLK_TCK, and every window duration computed from it is nonsense"
    return ticks


def remember(memory, name):
    _state, start, cmd, ppid = describe(int(name))
    assert isinstance(start, str), f"pid {name} was described with a start time of {start!r} instead of text; the tracker stores start times and compares them as strings, so a non-text one sorts arbitrarily and a reused pid looks like the same process"
    if start == "?":
        return
    owner = environ_owner(name)
    assert isinstance(owner, str), f"pid {name}'s environment answered an owner of {owner!r} instead of text; a non-text owner is written into the memory table and the first later comparison against it raises, losing this process's attribution"
    if not owner and ppid.isdigit():
        parent_pid = int(ppid)
        if parent_pid in memory:
            parent = memory[parent_pid]
            parent_start = describe(parent_pid)[1]
            if parent_start == "?" or parent_start == parent[0]:
                owner = parent[3]
    memory[int(name)] = (start, cmd, ppid, owner)


def track_window(entry, pid, tracked, now):
    (windows, mine), ppid = tracked, int(entry[2]) if entry[2].isdigit() else 0
    assert pid > 0, f"the window tracker was asked about pid {pid}; a window recorded under a non-positive pid collides with the group id the supervisor uses to decide what belongs to its own run"
    added = pid not in mine and (ppid == os.getpid() or ppid in mine)
    if added:
        mine.add(pid)
    if pid in mine and entry[3]:
        windows.setdefault(entry[3], [int(entry[0]), now])[1] = now
    assert isinstance(now, int), f"the window for pid {pid} was closed against a clock of {now!r} instead of clock ticks; a non-integer is stored as the last-seen value and every duration computed from it is meaningless"
    return added


def snapshot_procs(memory, windows, mine):
    now = now_ticks()
    assert isinstance(now, int), f"the snapshot compared process windows against a clock of {now!r} instead of clock ticks; a non-integer clock is stored as a window's last-seen value and every duration read from it is nonsense"
    for name in sorted((n for n in os.listdir("/proc") if n.isdigit()), key=int):
        pid = int(name)
        if pid not in memory:
            remember(memory, name)
        if pid in memory:
            track_window(memory[pid], pid, (windows, mine), now)
    assert all(pid > 0 for pid in memory), f"the process memory table keyed a non-positive pid among {sorted(pid for pid in memory if pid <= 0)}; the supervisor reaps by pid, and 0 is this run's own group"


def environ_owner(pid):
    assert pid != 0, f"the environment of pid {pid} was asked for; pid 0 is not a process and has no environment, so the empty answer reads as 'this process runs no test' rather than as a failed read"
    with contextlib.suppress(*GONE):
        with open(f"/proc/{pid}/environ", "rb") as f:
            for item in f.read().split(b"\0"):
                if item.startswith(b"SUITE_TEST_FILE="):
                    owner = item[16:].decode("utf8", "replace")
                    assert isinstance(owner, str), f"pid {pid}'s owner decoded to {owner!r} instead of text; a non-text owner is stored as the test's attribution and the first path comparison against it raises, dropping the whole window"
                    return owner
    return ""


def describe(pid):
    state, start, ppid, cmd, comm = "?", "?", "?", "", ""
    with contextlib.suppress(*GONE):
        with open(f"/proc/{pid}/stat") as f:
            raw = f.read()
            fields = raw.rsplit(")", 1)[1].split()
            assert len(fields) > 19, f"/proc/{pid}/stat carried only {len(fields)} fields after the command name; the tracker reads field 19 as the start time, so a shorter row raises and this process is never remembered"
            state, ppid, start = fields[0], fields[1], fields[19]
            comm = raw.split("(", 1)[1].rsplit(")", 1)[0]
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ").decode("utf8", "replace").strip()[:200]
            assert len(cmd) <= 200, f"pid {pid}'s command line came back as {len(cmd)} characters, past the 200-character cap the memory table stores; an uncapped row grows the table for every pid that outlives its test"
    return state, start, cmd or (f"({comm})" if comm else ""), ppid


def _ps_subreaper():
    assert isinstance(_table, dict), f"the adoption layer was asked whether this run reparents orphans, and it answers from a process table of type {type(_table).__name__}; without the table every process it can see looks adoptable"
    assert _born > 0, f"the layer's start-of-run clock is {_born}; every adoption decision compares a process's start against it, and a non-positive clock admits processes that started before this run"
    return True


def _ps_now():
    stamp = int(time.time())
    assert isinstance(stamp, int), f"the wall clock read {stamp!r} instead of a whole count of seconds; a window bound stored from it never compares correctly against a process's start"
    assert stamp > 0, f"the wall clock read {stamp}; process starts are compared against times of this shape, so a non-positive clock makes every process look newer than the run"
    return stamp


def _ps_describe(pid):
    row = _table.get(pid)
    if row is None:
        return "?", "?", "", "?"
    state, start, ppid, cmd = row
    assert isinstance(start, int), f"pid {pid} was recorded with a start of {start!r} instead of a whole count of seconds; sole_candidate places an orphan in a test's window by comparing that count, so a non-integer start leaves the leak unattributed"
    assert isinstance(ppid, int), f"pid {pid} was recorded with a parent of {ppid!r} instead of a pid; _ps_ours compares parents as integers to spot an orphan, and a non-integer parent never matches, so a reparented orphan is never adopted"
    return state, str(start) if start else "?", cmd, str(ppid)


def _ps_children():
    kids = {pid for pid, row in _table.items() if row[2] == os.getpid()}
    assert os.getpid() > 0, f"this process's own pid read as {os.getpid()}; children are found by matching their recorded parent to it, and a non-positive parent id matches no row, so the layer reports no children and never reaps an orphan"
    assert all(pid > 0 for pid in kids), f"the child set carried a non-positive pid among {sorted(kids)}; the supervisor signals and reaps by pid, and 0 is this run's own group"
    return kids


def _ps_ours(pid, ppid, start, runner):
    """Could this be one of ours, on nothing but the table?"""
    assert isinstance(start, int), f"pid {pid} was offered for adoption with a start of {start!r} instead of a whole count of seconds; the decision compares it against this run's start, and a non-integer raises, taking the whole snapshot down"
    assert runner > 0, f"the runner was named as pid {runner} to be excluded from adoption; a non-positive pid is not a process, so the layer treats the supervisor's own process group as an orphan candidate"
    if pid in (runner, os.getpid(), 1):
        return False
    if not isinstance(ppid, int):
        return False
    if ppid != 1 and ppid != pid and ppid in _table:
        return False
    return start >= _born


_group = 0


def _ps_adopted(runner):
    global _group
    found, maybe = set(), []
    for pid, (_state, start, ppid, _cmd) in _table.items():
        if not _ps_ours(pid, ppid, start, runner):
            continue
        if _supervisors.get(pid) == os.getpid() or pid in _reparented:
            found.add(pid)
        else:
            maybe.append(pid)
    assert runner not in found, f"the runner was named pid {runner} as a process that must never be adopted, yet it came back in the adoption set; the supervisor would signal and reap the process that is running it, ending its own run mid-suite"
    assert all(pid > 0 for pid in found), f"the adoption set carried a non-positive pid among {sorted(found)}; the supervisor signals and reaps by pid, and 0 is this run's own group"
    if not maybe:
        return found
    if not _group:
        _group = _ps_groups([runner]).get(runner, runner)
    found.update(pid for pid, pgid in _ps_groups(maybe).items() if pgid == _group)
    return found


def _ps_owner(pid):
    assert int(pid) > 0, f"the owner of pid {pid} was asked for; pid 0 is not a process and has no environment, so an empty answer reads as 'this process runs no test' rather than as a failed lookup"
    owner = _owners.get(int(pid), "")
    assert isinstance(owner, str), f"the recorded owner of pid {pid} is {owner!r} instead of text; the caller compares it against test file paths, and a non-text owner raises on the first comparison"
    return owner


def _ps_read_table():
    table = _ps_table(_ps_run(["ps", "-axo", PS_COLS]) or "") or _ps_table(_ps_run(["ps", "-axo", PS_COLS_BARE]) or "")
    assert isinstance(table, dict), f"ps answered neither column set ({PS_COLS!r} then {PS_COLS_BARE!r}); the adoption layer reads an empty table as 'there are no processes', so every orphan is missed and left for a later run"
    assert all(pid > 0 for pid in table), f"the ps table carried a non-positive pid among {sorted(table)}; the supervisor signals and reaps by pid, and 0 is this run's own group"
    return table


def _ps_forget(still_there):
    live = set(still_there)
    assert all(pid > 0 for pid in live), f"the live pid set carried a non-positive pid among {sorted(live)}; the caches are keyed by pid and swept against it, so a non-positive key survives the sweep and is looked up for a process that does not exist"
    for cache in (_owners, _supervisors):
        for gone in cache.keys() - live:
            cache.pop(gone, None)
    _descendants.intersection_update(live)
    _reparented.intersection_update(live)
    _probed.intersection_update(live)
    assert not (_probed - live), f"a probed pid survived the sweep of processes that are gone; the layer stops re-asking about a pid it marked probed, and when the kernel reuses it the layer adopts it as the process it replaced"


def _ps_walk(memory, windows, mine, now):
    assert isinstance(now, int), f"the walk compared process windows against a clock of {now!r} instead of a whole count of seconds; a non-integer is stored as a window bound and every duration read from it is meaningless"
    growing = True
    while growing:
        growing = False
        for pid in sorted(_table):
            if pid not in memory:
                remember(memory, pid)
            entry = memory.get(pid)
            if not entry:
                continue
            growing = track_window(entry, pid, (windows, mine), now) or growing
            fresh = _table[pid][2]
            last = _seen.get(pid, fresh)
            if last != fresh and fresh == 1 and last in mine:
                _reparented.add(pid)
            _seen[pid] = fresh
    assert all(pid > 0 for pid in mine), f"the tracked set carried a non-positive pid among {sorted(mine)}; the walk marks a pid as reparented from this set, and a non-positive member names the caller's own process group"


def _ps_attribute(memory):
    assert all(pid > 0 for pid in _owners), f"a recorded owner is keyed under a non-positive pid among {sorted(_owners)}; attribution is looked up by pid, and a key the supervisor can never name attributes the leak to nothing"
    for pid, owner in _owners.items():
        entry = memory.get(pid)
        if entry and not entry[3]:
            assert isinstance(owner, str), f"the owner of pid {pid} was recorded as {owner!r} instead of text; it is written into the memory table as the test's attribution, and the first path comparison against it raises, dropping the window"
            memory[pid] = (entry[0], entry[1], entry[2], owner)


def _ps_snapshot(memory, windows, mine):
    global _table
    now = int(time.time())
    _table = _ps_read_table()
    assert all(pid > 0 for pid in _table), f"the table this snapshot read carries a non-positive pid among {sorted(_table)}; every later decision keys off it, and a non-positive key names the caller's own process group"
    _ps_forget(_table)
    _ps_walk(memory, windows, mine, now)
    ask = [p for p, row in _table.items()
           if p != 1 and p != os.getpid() and p not in _probed
           and (p in mine or row[2] == 1 or row[2] not in _table)]
    files, supers, queried = _ps_owners_for(ask)
    assert queried <= set(_table), f"the owner scan marked pid(s) {sorted(queried - set(_table))} as probed that are not in the table it just read; the layer stops re-asking a probed pid, so one marked in error is never attributed to a test"
    _owners.update(files)
    _supervisors.update(supers)
    _probed.update(queried)
    _ps_attribute(memory)
    _descendants.update(mine)


if sys.platform == "darwin":
    become_subreaper = _ps_subreaper
    direct_children = _ps_children
    adopted = _ps_adopted
    now_ticks = _ps_now
    snapshot_procs = _ps_snapshot
    environ_owner = _ps_owner
    describe = _ps_describe