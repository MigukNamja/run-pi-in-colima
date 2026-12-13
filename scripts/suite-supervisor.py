#!/usr/bin/env python3
import contextlib
import ctypes
import os
import shutil
import signal
import sys
import tempfile
import time

PR_SET_CHILD_SUBREAPER = 36
MANIFEST_ENV = "SUITE_SUPERVISOR_MANIFEST"
POLL_S = 0.05
JOIN_BOUND_S = 30.0
EXIT_REFUSED = 3
EXIT_LEAKED = 4
EXIT_CHECK_OFF = 5
EXIT_NO_RUNNER = 127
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


def exit_code(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    return 128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else 1


def spawn_runner(argv, manifest):
    env = {**os.environ, MANIFEST_ENV: manifest, "SUITE_SUPERVISOR_PID": str(os.getpid())}
    return os.posix_spawn(shutil.which(argv[0]) or argv[0], argv, env)


def owning_test(memory, pid):
    for _ in range(40):
        entry = memory.get(pid)
        if not entry or describe(pid)[1] != entry[0]:
            return ""
        if entry[3]:
            return entry[3]
        pid = int(entry[2]) if entry[2].isdigit() else 0
    return ""


def described(memory, pid):
    _state, start, cmd, parent = describe(pid)
    old = memory.get(pid) or (start, "", parent, "")
    return (old[0], old[1], old[2]) if start == "?" else (start, cmd or old[1], old[2])


def sole_candidate(windows, start):
    if not start.isdigit():
        return ""
    live = [o for o, (lo, hi) in windows.items() if lo <= int(start) <= hi]
    return live[0] if len(live) == 1 else ""


ANON_CEILING = "*anonymous* max="


def load_lines():
    try:
        with open(os.environ.get("SUITE_ORPHAN_BASELINE", "")) as f:
            return [line.strip() for line in f if line.strip()]
    except OSError:
        return []


def load_baseline():
    return {line for line in load_lines() if not line.startswith(ANON_CEILING)}


def load_anon_ceiling():
    nums = [line[len(ANON_CEILING):] for line in load_lines() if line.startswith(ANON_CEILING)]
    return int(nums[0]) if nums and nums[0].isdigit() else 0


def matching(baseline, owner):
    return {b for b in baseline if owner and (owner == b or owner.endswith("/" + b))}


class Watch:
    def __init__(self, runner, memory):
        self.runner = runner
        self.orphans = {}
        self.runner_status = None
        self.windows = {}
        self.mine = set()
        self.memory = memory
        self.baseline = load_baseline()
        self.ceiling = load_anon_ceiling()
        self.anonymous = 0
        self.fired = set()
        self.violations = 0

    def tolerate(self, owner):
        if not owner:
            self.anonymous += 1
            return self.anonymous <= self.ceiling
        hit = matching(self.baseline, owner)
        self.fired |= hit
        return bool(hit)

    def note(self, pid):
        if pid == self.runner or pid in self.orphans:
            return
        start, cmd, ppid = described(self.memory, pid)
        owner = owning_test(self.memory, pid) or sole_candidate(self.windows, start)
        known = self.tolerate(owner)
        self.orphans[pid] = (start, cmd, known)
        self.violations += 0 if known else 1
        label = "KNOWN-ORPHAN (baseline, burn it down)" if known else "ORPHAN"
        seen = (f" test={owner}" if owner else "") + (f" cmd={cmd}" if cmd else "")
        sys.stderr.write(f"suite-supervisor: {label} pid={pid} start={start} parent={ppid}{seen} reparented to the supervisor\n")

    def sweep(self):
        snapshot_procs(self.memory, self.windows, self.mine)
        for pid in direct_children() - {self.runner}:
            if describe(pid)[0] == "Z":
                continue
            self.note(pid)
            if self.runner_status is None and self.orphans[pid][2]:
                continue
            with contextlib.suppress(ProcessLookupError):
                os.kill(pid, signal.SIGKILL)
        for _ in range(len(direct_children()) + 1):
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return True
            if pid == 0:
                return False
            if pid == self.runner:
                self.runner_status = exit_code(status)
        return False


def join_all(watch):
    deadline = time.monotonic() + JOIN_BOUND_S
    while time.monotonic() < deadline:
        if watch.sweep():
            return True
        time.sleep(0.02)
    return False


def reap_paths(handle):
    try:
        handle.seek(0)
        paths = [p for p in handle.read().decode().split("\n") if p]
    except OSError:
        paths = []
    left = []
    for p in paths:
        try:
            left += os.listdir(p)
        except OSError:
            continue
        shutil.rmtree(p, ignore_errors=True)
        if os.path.exists(p):
            left.append(f"(reap failed: {p})")
    count = len(left)
    if count:
        shown = ", ".join(left[:10])
        more = f", +{count - 10} more" if count > 10 else ""
        sys.stderr.write(f"test-parallel: {count} temp entries left behind by tests (removed): {shown}{more}\n")


def start(argv):
    if not argv:
        sys.stderr.write("suite-supervisor: usage: suite-supervisor.py <command> [args...]\n")
        return None
    try:
        become_subreaper()
    except OSError as e:
        sys.stderr.write(f"suite-supervisor: refusing to run the suite: {e}\n")
        return None
    handle = tempfile.NamedTemporaryFile(prefix="suite-manifest-")
    memory = {}
    snapshot_procs(memory, {}, set())
    try:
        runner = spawn_runner(argv, handle.name)
    except OSError:
        handle.close()
        raise
    watch = Watch(runner, memory)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda s, _f: os.kill(runner, s) if watch.runner_status is None else None)
    return watch, handle


def settle(watch, handle):
    code = watch.runner_status
    if join_all(watch):
        reap_paths(handle)
    else:
        sys.stderr.write(f"suite-supervisor: no ECHILD within {JOIN_BOUND_S}s; nothing was deleted; leaked pids: {sorted(direct_children())}\n")
        code = code or EXIT_LEAKED
    sys.stderr.write(f"suite-supervisor: {watch.anonymous} unattributed orphans, ceiling {watch.ceiling}\n")
    for entry in sorted(watch.baseline - watch.fired):
        sys.stderr.write(f"suite-supervisor: baseline entry {entry} produced no orphan this run\n")
    if watch.violations:
        code = code or 1
    if os.environ.get("SUITE_ORPHAN_CHECK") == "off":
        sys.stderr.write("suite-supervisor: orphan check DISABLED; a run that cannot see orphans is not green\n")
        code = code or EXIT_CHECK_OFF
    return code


def main(argv):
    try:
        started = start(argv)
    except OSError as e:
        sys.stderr.write(f"suite-supervisor: cannot run {argv[0]}: {e}\n")
        return EXIT_NO_RUNNER
    if started is None:
        return EXIT_REFUSED
    watch, handle = started
    while watch.runner_status is None:
        watch.sweep()
        time.sleep(POLL_S)
    code = settle(watch, handle)
    handle.close()
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
