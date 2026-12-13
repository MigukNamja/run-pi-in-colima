import contextlib
import ctypes
import os

PR_SET_CHILD_SUBREAPER = 36
GONE = (FileNotFoundError, ProcessLookupError, PermissionError)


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