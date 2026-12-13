import contextlib
import ctypes
import os
import subprocess
import sys
import time

PR_SET_CHILD_SUBREAPER = 36
GONE = (FileNotFoundError, ProcessLookupError, PermissionError)
PS_COLS = "pid=,ppid=,stat=,lstart=,command="
PS_COLS_BARE = "pid=,ppid=,stat=,lstart="
PS_ENV_COLS = "pid=,command="
PS_START_FMT = "%a %b %d %H:%M:%S %Y"
PS_BOUND_S = 10.0
PS_ENV_CHUNK = 400
SUITE_KEY = "SUITE_TEST_FILE="

_table = {}
_owners = {}
_seen = {}
_descendants = set()


def become_subreaper():
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_CHILD_SUBREAPER) failed")


def direct_children():
    out = set()
    with contextlib.suppress(*GONE):
        for tid in os.listdir("/proc/self/task"):
            with open(f"/proc/self/task/{tid}/children") as f:
                out.update(int(p) for p in f.read().split())
    return out


def adopted(runner):
    return direct_children() - {runner}


def now_ticks():
    with open("/proc/uptime") as f:
        return int(float(f.read().split()[0]) * os.sysconf("SC_CLK_TCK"))


def remember(memory, name):
    _state, start, cmd, ppid = describe(int(name))
    if start == "?":
        return
    owner = environ_owner(name)
    if not owner and ppid.isdigit() and int(ppid) in memory:
        owner = memory[int(ppid)][3]
    memory[int(name)] = (start, cmd, ppid, owner)


def track_window(entry, pid, tracked, now):
    (windows, mine), ppid = tracked, int(entry[2]) if entry[2].isdigit() else 0
    if ppid == os.getpid() or ppid in mine:
        mine.add(pid)
    if pid in mine and entry[3]:
        windows.setdefault(entry[3], [int(entry[0]), now])[1] = now


def snapshot_procs(memory, windows, mine):
    now = now_ticks()
    for name in sorted((n for n in os.listdir("/proc") if n.isdigit()), key=int):
        pid = int(name)
        if pid not in memory:
            remember(memory, name)
        if pid in memory:
            track_window(memory[pid], pid, (windows, mine), now)


def environ_owner(pid):
    with contextlib.suppress(*GONE):
        with open(f"/proc/{pid}/environ", "rb") as f:
            for item in f.read().split(b"\0"):
                if item.startswith(b"SUITE_TEST_FILE="):
                    return item[16:].decode("utf8", "replace")
    return ""


def describe(pid):
    state, start, ppid, cmd, comm = "?", "?", "?", "", ""
    with contextlib.suppress(*GONE):
        with open(f"/proc/{pid}/stat") as f:
            raw = f.read()
            fields = raw.rsplit(")", 1)[1].split()
            state, ppid, start = fields[0], fields[1], fields[19]
            comm = raw.split("(", 1)[1].rsplit(")", 1)[0]
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ").decode("utf8", "replace").strip()[:200]
    return state, start, cmd or (f"({comm})" if comm else ""), ppid


def _ps_start(text):
    try:
        return int(time.mktime(time.strptime(text, PS_START_FMT)))
    except ValueError:
        return 0


def _ps_table(text):
    rows = {}
    for line in text.splitlines():
        parts = line.split(None, 8)
        if len(parts) < 8 or not parts[0].isdigit():
            continue
        try:
            rows[int(parts[0])] = (parts[2], _ps_start(" ".join(parts[3:8])), int(parts[1]), parts[8] if len(parts) > 8 else "")
        except ValueError:
            continue
    return rows


def _ps_owners(text):
    found = {}
    for line in text.splitlines():
        parts = line.split(None, 1)
        if len(parts) < 2 or not parts[0].isdigit():
            continue
        for token in parts[1].split():
            if token.startswith(SUITE_KEY):
                found[int(parts[0])] = token[len(SUITE_KEY):]
                break
    return found


def _ps_run(argv):
    try:
        return subprocess.run(argv, capture_output=True, text=True, timeout=PS_BOUND_S).stdout
    except (OSError, ValueError, subprocess.SubprocessError):
        return ""


def _ps_owners_for(pids):
    found, ordered = {}, sorted(pids)
    for i in range(0, len(ordered), PS_ENV_CHUNK):
        chunk = ordered[i:i + PS_ENV_CHUNK]
        found.update(_ps_owners(_ps_run(["ps", "-E", "-p", ",".join(str(p) for p in chunk), PS_ENV_COLS])))
    return found


def _ps_subreaper():
    return True


def _ps_now():
    return int(time.time())


def _ps_describe(pid):
    state, start, ppid, cmd = _table.get(pid) or ("?", 0, "?", "")
    return state, start if start else "?", cmd, str(ppid)


def _ps_children():
    return {pid for pid, row in _table.items() if row[2] == os.getpid()}


def _ps_adopted(runner):
    return {pid for pid in _descendants if pid != runner and pid in _seen
            and str(_seen[pid]) != _ps_describe(pid)[3]}


def _ps_owner(pid):
    return _owners.get(int(pid), "")


def _ps_read_table():
    return _ps_table(_ps_run(["ps", "-axo", PS_COLS])) or _ps_table(_ps_run(["ps", "-axo", PS_COLS_BARE]))


def _ps_snapshot(memory, windows, mine):
    global _table
    now = int(time.time())
    _table = _ps_read_table()
    _owners.update(_ps_owners_for(set(_table) - set(_owners)))
    for pid in sorted(_table):
        if pid not in memory:
            remember(memory, pid)
        entry = memory.get(pid)
        if entry:
            track_window(entry, pid, (windows, mine), now)
            if pid not in _seen or entry[2] != _seen[pid]:
                _seen[pid] = entry[2]
    _descendants.clear()
    _descendants.update(mine)


if sys.platform == "darwin":
    become_subreaper = _ps_subreaper
    direct_children = _ps_children
    adopted = _ps_adopted
    now_ticks = _ps_now
    snapshot_procs = _ps_snapshot
    environ_owner = _ps_owner
    describe = _ps_describe