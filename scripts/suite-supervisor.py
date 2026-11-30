#!/usr/bin/env python3
import ctypes
import os
import shutil
import signal
import sys
import tempfile
import time

PR_SET_CHILD_SUBREAPER = 36
MANIFEST_ENV = "SUITE_SUPERVISOR_MANIFEST"
POLL_S = 0.1
JOIN_BOUND_S = 30.0
EXIT_REFUSED = 3
EXIT_LEAKED = 4


def become_subreaper():
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_CHILD_SUBREAPER) failed")


def direct_children():
    out = set()
    try:
        for tid in os.listdir("/proc/self/task"):
            with open(f"/proc/self/task/{tid}/children") as f:
                out.update(int(p) for p in f.read().split())
    except OSError:
        pass
    return out


def snapshot_procs(memory):
    for name in os.listdir("/proc"):
        if not name.isdigit() or int(name) in memory:
            continue
        start, cmd = describe(int(name))
        ppid = "?"
        try:
            with open(f"/proc/{name}/stat") as f:
                ppid = f.read().rsplit(")", 1)[1].split()[1]
        except OSError:
            pass
        if start != "?":
            memory[int(name)] = (start, cmd, ppid)


def describe(pid):
    start, cmd = "?", ""
    try:
        with open(f"/proc/{pid}/stat") as f:
            start = f.read().rsplit(")", 1)[1].split()[19]
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ").decode("utf8", "replace").strip()[:200]
    except OSError:
        pass
    return start, cmd


def exit_code(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    return 128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else 1


def spawn_runner(argv, manifest):
    pid = os.fork()
    if pid == 0:
        os.environ[MANIFEST_ENV] = manifest
        os.environ["SUITE_SUPERVISOR_PID"] = str(os.getppid())
        try:
            os.execvp(argv[0], argv)
        finally:
            os._exit(127)
    return pid


def owning_test(memory, pid):
    for _ in range(40):
        entry = memory.get(pid)
        if not entry:
            return ""
        for word in entry[1].split():
            if word.endswith(".test.mjs"):
                return word
        pid = int(entry[2]) if entry[2].isdigit() else 0
    return ""


class Watch:
    def __init__(self, runner):
        self.runner = runner
        self.orphans = {}
        self.runner_status = None
        self.memory = {}

    def note(self, pid, alive):
        if pid == self.runner or pid in self.orphans:
            return
        start, cmd, ppid = self.memory.get(pid, (*describe(pid), "?"))
        self.orphans[pid] = (start, cmd)
        owner = owning_test(self.memory, pid)
        seen = (f" test={owner}" if owner else "") + (f" cmd={cmd}" if cmd else "")
        sys.stderr.write(f"suite-supervisor: ORPHAN pid={pid} start={start} parent={ppid}{seen} reparented to the supervisor; zero tolerance, the run fails\n")

    def sweep(self):
        snapshot_procs(self.memory)
        for pid in direct_children() - {self.runner}:
            self.note(pid, True)
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return True
            if pid == 0:
                return False
            if pid == self.runner:
                self.runner_status = exit_code(status)
            else:
                self.note(pid, False)


def join_all(watch):
    deadline = time.monotonic() + JOIN_BOUND_S
    while time.monotonic() < deadline:
        if watch.sweep():
            return True
        time.sleep(0.02)
    return False


def reap_paths(manifest):
    try:
        with open(manifest) as f:
            paths = [p for p in f.read().split("\n") if p]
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
    if left:
        shown = ", ".join(left[:10])
        more = f", +{len(left) - 10} more" if len(left) > 10 else ""
        sys.stderr.write(f"test-parallel: {len(left)} temp entries left behind by tests (removed): {shown}{more}\n")


def main(argv):
    if not argv:
        sys.stderr.write("suite-supervisor: usage: suite-supervisor.py <command> [args...]\n")
        return EXIT_REFUSED
    try:
        become_subreaper()
    except OSError as e:
        sys.stderr.write(f"suite-supervisor: refusing to run the suite: {e}\n")
        return EXIT_REFUSED
    fd, manifest = tempfile.mkstemp(prefix="suite-manifest-")
    os.close(fd)
    runner = spawn_runner(argv, manifest)
    watch = Watch(runner)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda s, _f: os.kill(runner, s) if watch.runner_status is None else None)
    while watch.runner_status is None:
        watch.sweep()
        time.sleep(POLL_S)
    converged = join_all(watch)
    code = watch.runner_status
    if converged:
        reap_paths(manifest)
    else:
        left = sorted(direct_children())
        sys.stderr.write(f"suite-supervisor: no ECHILD within {JOIN_BOUND_S}s; nothing was deleted; leaked pids: {left}\n")
        code = code or EXIT_LEAKED
    if watch.orphans:
        code = code or 1
    try:
        os.unlink(manifest)
    except OSError:
        pass
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
