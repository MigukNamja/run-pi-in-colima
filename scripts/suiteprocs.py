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
PS_GROUP_COLS = "pid=,pgid="
PS_START_FMT = "%a %b %d %H:%M:%S %Y"
PS_BOUND_S = 10.0
PS_ENV_CHUNK = 400
SUITE_KEY = "SUITE_TEST_FILE="
SUPERVISOR_KEY = "SUITE_SUPERVISOR_PID="

_table = {}
_owners = {}
_supervisors = {}
_probed = set()
_seen = {}
_descendants = set()
_reparented = set()
_born = int(time.time())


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
    added = pid not in mine and (ppid == os.getpid() or ppid in mine)
    if added:
        mine.add(pid)
    if pid in mine and entry[3]:
        windows.setdefault(entry[3], [int(entry[0]), now])[1] = now
    return added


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


def _ps_env(text):
    files, supers = {}, {}
    for line in text.splitlines():
        parts = line.split(None, 1)
        if len(parts) < 2 or not parts[0].isdigit():
            continue
        pid = int(parts[0])
        for token in parts[1].split():
            if token.startswith(SUITE_KEY):
                files[pid] = token[len(SUITE_KEY):]
            elif token.startswith(SUPERVISOR_KEY):
                supers[pid] = int(token[len(SUPERVISOR_KEY):] or 0)
    return files, supers


def _ps_run(argv):
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=PS_BOUND_S)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    return done.stdout if done.returncode == 0 else None


def _ps_env_singles(chunk):
    pairs = [(pid, _ps_run(["ps", "-wwwE", "-p", str(pid), "-o", PS_ENV_COLS])) for pid in chunk]
    got = [(pid, found) for pid, found in pairs if found is not None]
    return "".join(found for _pid, found in got), [pid for pid, _found in got]


def _ps_owners_for(pids):
    files, supers, ordered, queried = {}, {}, sorted(pids), set()
    for i in range(0, len(ordered), PS_ENV_CHUNK):
        chunk = ordered[i:i + PS_ENV_CHUNK]
        text = _ps_run(["ps", "-wwwE", "-p", ",".join(str(p) for p in chunk), "-o", PS_ENV_COLS])
        if text is None and len(chunk) > 1:
            text, hit = _ps_env_singles(chunk)
            queried |= set(hit)
        elif text is not None:
            queried |= set(chunk)
        if text:
            got_files, got_supers = _ps_env(text)
            files.update(got_files)
            supers.update(got_supers)
    return files, supers, queried


def _ps_subreaper():
    return True


def _ps_now():
    return int(time.time())


def _ps_describe(pid):
    state, start, ppid, cmd = _table.get(pid) or ("?", 0, "?", "")
    return state, str(start) if start else "?", cmd, str(ppid)


def _ps_children():
    return {pid for pid, row in _table.items() if row[2] == os.getpid()}


def _ps_ours(pid, ppid, start, runner):
    """Could this be one of ours, on nothing but the table?"""
    if pid in (runner, os.getpid(), 1):
        return False
    if ppid != 1 and ppid != pid and ppid in _table:
        return False
    return start >= _born


def _ps_groups(pids):
    groups, ordered = {}, sorted(pids)
    for i in range(0, len(ordered), PS_ENV_CHUNK):
        cols = ",".join(str(p) for p in ordered[i:i + PS_ENV_CHUNK])
        text = _ps_run(["ps", "-o", PS_GROUP_COLS, "-p", cols])
        for line in (text or "").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                groups[int(parts[0])] = int(parts[1])
    return groups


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
    if not maybe:
        return found
    if not _group:
        _group = _ps_groups([runner]).get(runner, runner)
    found.update(pid for pid, pgid in _ps_groups(maybe).items() if pgid == _group)
    return found


def _ps_owner(pid):
    return _owners.get(int(pid), "")


def _ps_read_table():
    return _ps_table(_ps_run(["ps", "-axo", PS_COLS]) or "") or _ps_table(_ps_run(["ps", "-axo", PS_COLS_BARE]) or "")


def _ps_forget(still_there):
    live = set(still_there)
    for cache in (_owners, _supervisors):
        for gone in cache.keys() - live:
            cache.pop(gone, None)
    _descendants.intersection_update(live)
    _reparented.intersection_update(live)
    _probed.intersection_update(live)


def _ps_walk(memory, windows, mine, now):
    growing = True
    while growing:
        growing = False
        for pid in sorted(_table):
            if pid not in memory:
                remember(memory, pid)
            entry = memory.get(pid)
            if not entry:
                continue
            ppid = entry[2]
            growing = track_window(entry, pid, (windows, mine), now) or growing
            fresh = _table[pid][2]
            last = _seen.get(pid, fresh)
            if last != fresh and fresh == 1 and last in mine:
                _reparented.add(pid)
            _seen[pid] = fresh


def _ps_attribute(memory):
    for pid, owner in _owners.items():
        entry = memory.get(pid)
        if entry and not entry[3]:
            memory[pid] = (entry[0], entry[1], entry[2], owner)


def _ps_snapshot(memory, windows, mine):
    global _table
    now = int(time.time())
    _table = _ps_read_table()
    _ps_forget(_table)
    _ps_walk(memory, windows, mine, now)
    ask = [p for p, row in _table.items()
           if p != 1 and p != os.getpid() and p not in _probed
           and (p in mine or row[2] == 1 or row[2] not in _table)]
    files, supers, queried = _ps_owners_for(ask)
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