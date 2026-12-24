#!/usr/bin/env python3
import os
import shutil
import signal
import sys
import tempfile
import time

from suiteprocs import adopted, become_subreaper, describe, direct_children, snapshot_procs
from suitesupervisorlib import kill_or_mark, note_unkillable, report_crash

MANIFEST_ENV = "SUITE_SUPERVISOR_MANIFEST"
POLL_S = 0.05
JOIN_BOUND_S = 30.0
EXIT_REFUSED = 3
EXIT_LEAKED = 4
EXIT_CHECK_OFF = 5
EXIT_ORPHANS = 6
EXIT_ORPHANS_AND_FAILED = 8
EXIT_NO_RUNNER = 127


def exit_code(status):
    assert isinstance(status, int), f"exit_code decodes the runner's wait status {status!r} as bit fields, and a value that is not one decodes as the status of a child that never ran"
    assert os.WIFEXITED(status) or os.WIFSIGNALED(status), f"exit_code decodes how the runner ended, and a wait status describing a child still stopped is read as an exit of 1 — a suite that passed is reported as a failure"
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    return 128 + os.WTERMSIG(status) if os.WIFSIGNALED(status) else 1


def spawn_runner(argv, manifest):
    assert isinstance(argv, list) and len(argv) >= 1, f"spawn_runner execs {argv!r} in place of the suite it forks, and an argv with no program in it leaves the forked child running the supervisor's own code instead of the tests"
    assert isinstance(manifest, str) and manifest != "", f"spawn_runner exports {manifest!r} as the manifest the runner appends the temp dirs its tests fill to, and a runner with no path to append to leaves every one of them behind after the suite"
    pid = os.fork()
    if pid == 0:
        os.environ[MANIFEST_ENV] = manifest
        os.environ["SUITE_SUPERVISOR_PID"] = str(os.getppid())
        try:
            os.setpgid(0, 0)
            os.execvp(argv[0], argv)
        finally:
            raise SystemExit(127)
    return pid


def owning_test(memory, pid):
    assert isinstance(memory, dict), f"owning_test walks up from pid {pid} through the process table, and a table that is not keyed by pid finds no row, so the process is reported as an orphan with no test to blame"
    assert isinstance(pid, int) and pid > 0, f"owning_test was handed the pid {pid!r} whose test leaked it, and a pid that is not a count of a real process has no parents to walk, so a test that leaked a writer is never named"
    for _ in range(40):
        entry = memory.get(pid)
        if not entry or describe(pid)[1] != entry[0]:
            return ""
        if entry[3]:
            return entry[3]
        pid = int(entry[2]) if entry[2].isdigit() else 0
    return ""


def described(memory, pid):
    assert isinstance(memory, dict) and isinstance(pid, int), f"described keeps the first sight of pid {pid!r} against what the process table said then, and a pid that is not a count of a real process keeps nothing worth comparing it to"
    _state, start, cmd, parent = describe(pid)
    assert start == "?" or start.isdigit(), f"described read the start time {start!r} of pid {pid}, and sole_candidate places an orphan in a test's window by comparing that count of ticks, so a start that is neither digits nor '?' leaves the leak unattributed and fails a run whose tests passed"
    old = memory.get(pid) or (start, "", parent, "")
    return (old[0], old[1], old[2]) if start == "?" else (start, cmd or old[1], old[2])


def attribution(memory, windows, pid, start):
    assert isinstance(memory, dict) and isinstance(windows, dict), f"attribution reads the process table of type {type(memory).__name__} and the test windows of type {type(windows).__name__} to name the test an orphan belongs to, and either one that is not a mapping leaves the leak line naming no test at all"
    assert isinstance(pid, int) and pid > 0 and isinstance(start, str), f"attribution was handed the pid {pid!r} and start {start!r} of the orphan whose test to name, and a pair that is not a real process leaves the run reporting a leak with nothing to blame"
    traced = owning_test(memory, pid)
    owner = traced or sole_candidate(windows, start)
    return owner, ("parentage" if traced else "window") if owner else "none"


def sole_candidate(windows, start):
    assert isinstance(windows, dict) and isinstance(start, str), f"sole_candidate finds the one test alive when the orphan's start time {start!r} fell, and it unpacks each window into two bounds, so a value that is not a mapping of owner to window places no orphan in any test"
    assert all(isinstance(bound, int) for window in windows.values() for bound in window), f"sole_candidate compares the orphan's start time against every window's two bounds, and a bound that is not a count of ticks raises inside the sweep rather than placing that orphan in no test"
    if not start.isdigit():
        return ""
    live = [o for o, (lo, hi) in windows.items() if lo <= int(start) <= hi]
    return live[0] if len(live) == 1 else ""


ANON_CEILING = "*anonymous* max="


def load_lines():
    try:
        with open(os.environ.get("SUITE_ORPHAN_BASELINE", "")) as f:
            lines = [line.strip() for line in f if line.strip()]
    except OSError:
        return []
    assert isinstance(lines, list) and all(isinstance(line, str) for line in lines), f"load_lines read {len(lines)} lines of the orphan baseline, and every line is a test path or the anonymous ceiling, so a line that is not text would raise inside the sweep when its owner is matched against it"
    assert os.environ.get("SUITE_ORPHAN_BASELINE", "") != "" or not lines, f"SUITE_ORPHAN_BASELINE names no baseline file yet {len(lines)} lines were read, so those names came from a file this run was never pointed at and orphans no baseline listed would be excused as known"
    return lines


def load_orphan_baseline():
    lines = load_lines()
    baseline = {line for line in lines if not line.startswith(ANON_CEILING)}
    assert len(baseline) <= len(lines), f"the baseline keeps {len(baseline)} of the {len(lines)} lines read, and a set larger than the lines it was built from would name a test no baseline file listed"
    assert all(name and not name.startswith(ANON_CEILING) for name in baseline), f"load_orphan_baseline keeps the names whose orphans this run forgives, and the anonymous ceiling left among them would be reported every run as a baseline entry that produced no orphan"
    return baseline


def load_anon_ceiling():
    lines = load_lines()
    nums = [line[len(ANON_CEILING):] for line in lines if line.startswith(ANON_CEILING)]
    assert len(nums) <= 1, f"one baseline names one ceiling for unattributed orphans and read {len(nums)} here, and a second one is ignored while still being reported as a baseline entry that produced no orphan"
    assert not nums or nums[0].isdigit(), f"the baseline's ceiling for unattributed orphans read as {nums[0]!r}, and a ceiling that is not a whole count of orphans reads as 0 — the first unattributed orphan fails a run whose tests passed"
    return int(nums[0]) if nums and nums[0].isdigit() else 0


def matching(baseline, owner):
    assert isinstance(baseline, (set, frozenset)) and isinstance(owner, str), f"matching asks which of the baselined names the orphan's owner falls under, and a baseline that is not a collection of names or an owner that is not text matches nothing, so a known orphan is killed and a leak is reported"
    hits = {b for b in baseline if owner and (owner == b or owner.endswith("/" + b))}
    assert all(owner == hit or owner.endswith("/" + hit) for hit in hits), f"matching forgives this orphan against the baselined names {sorted(hits)}, and forgiving one at a partial path would excuse a leak from a test whose name merely ends the same way"
    return hits


class Watch:
    def __init__(self, runner, memory):
        assert isinstance(runner, int) and runner > 0, f"the watch treats every adopted process that is not the runner {runner!r} as an orphan, and a runner that is not a live pid makes the suite runner itself an orphan the sweep kills"
        assert isinstance(memory, dict), f"the watch decides what each adopted process is from the process table of type {type(memory).__name__} it was handed, and a table that is not keyed by pid reads every orphan as new and kills it"
        self.runner = runner
        self.orphans = {}
        self.runner_status = None
        self.windows = {}
        self.mine = set()
        self.memory = memory
        self.baseline = load_orphan_baseline()
        self.ceiling = load_anon_ceiling()
        self.anonymous = 0
        self.fired = set()
        self.unkillable = set()

    def tolerate(self, owner, source):
        assert isinstance(owner, str), f"tolerate weighs the owner {owner!r} of an adopted process against the baseline of forgiven tests, and an owner that is not text has no name to compare against, so a known orphan is killed as a leak"
        assert source in ("none", "parentage", "window"), f"tolerate weighs the attribution source {source!r} of an adopted process between evidence and a window guess, and a source outside the three attribution() names is weighed as neither, so a daemon misattributed to a test's window fails the run as that test's owned leak again"
        if source == "window" and owner and sys.platform == "darwin" and matching(self.baseline, owner):
            self.fired |= matching(self.baseline, owner)
            return True
        if not owner or source == "window":
            self.anonymous += 1
            return self.anonymous <= self.ceiling
        hit = matching(self.baseline, owner)
        self.fired |= hit
        assert hit <= self.baseline, f"tolerate forgave the orphan of {owner!r} against the baseline entries {sorted(hit - self.baseline)}, names no baseline file listed, so a leak is excused by a test nobody vouched for"
        return bool(hit)

    def note(self, pid):
        assert isinstance(pid, int) and pid > 0, f"note records pid {pid!r} as an orphan reparented to the supervisor and names it in the leak list, and a pid that is not a real process would put a process that never ran in the report that fails the suite"
        if pid == self.runner or pid in self.orphans:
            return
        start, cmd, ppid = described(self.memory, pid)
        owner, source = attribution(self.memory, self.windows, pid, start)
        known = self.tolerate(owner, source)
        self.orphans[pid] = (start, cmd, known, owner, source)
        assert not known or owner or self.anonymous <= self.ceiling, f"note spares pid {pid} from the sweep only on a baseline name or inside the anonymous ceiling, and an ownerless orphan spared past that ceiling is a leak the run reports green"
        label = "KNOWN-ORPHAN (baseline, burn it down)" if known else "ORPHAN"
        seen = (f" test={owner} by={source}" if owner else "") + (f" cmd={cmd}" if cmd else "")
        sys.stderr.write(f"suite-supervisor: {label} pid={pid} start={start} parent={ppid}{seen} reparented to the supervisor\n")

    def sweep(self):
        assert isinstance(self.orphans, dict), f"the sweep records every orphan it finds in {type(self.orphans).__name__}, and the leak list settle reports at the end of the run is built out of it, so a record that is not a mapping by pid names nothing to the operator"
        snapshot_procs(self.memory, self.windows, self.mine)
        for pid in adopted(self.runner):
            if describe(pid)[0] == "Z":
                continue
            self.note(pid)
            if self.runner_status is None and self.orphans[pid][2]:
                continue
            assert pid not in (self.runner, os.getpid()), f"the sweep is about to SIGKILL pid {pid} as an orphan the suite left behind, and a pid that is the runner {self.runner} or the supervisor itself ends the run it is grading"
            kill_or_mark(self.unkillable, pid)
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
    assert isinstance(watch, Watch) and isinstance(watch.orphans, dict), f"join_all sweeps until the runner is collected and settle reads the orphan table {type(watch).__name__} holds out of it, and a watch that holds none reports a leak list the run cannot be graded on"
    assert watch.runner > 0, f"join_all waits for the runner {watch.runner!r} to be collected, and a watch with no runner pid never sees ECHILD — the run burns the whole join bound and reports leaked pids for a suite that finished"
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
    assert isinstance(paths, list), f"reap_paths splits the manifest at {manifest!r} into the temp dirs to reap, and a manifest that is not a list of dirs is walked as its characters and reaps each of them"
    left = []
    for p in paths:
        assert p != os.sep, f"the runner registered {p!r} as a temp dir to reap, and a manifest line naming the filesystem root would delete the whole machine at the end of the suite"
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
    assert argv and all(isinstance(a, str) for a in argv), f"start turns {argv!r} into the suite runner it forks, and a command line carrying a value that is not text is handed to execvp as one"
    if not argv:
        sys.stderr.write("suite-supervisor: usage: suite-supervisor.py <command> [args...]\n")
        return None
    try:
        become_subreaper()
    except OSError as e:
        sys.stderr.write(f"suite-supervisor: refusing to run the suite: {e}\n")
        return None
    fd, manifest = tempfile.mkstemp(prefix="suite-manifest-")
    os.close(fd)
    memory = {}
    snapshot_procs(memory, {}, set())
    assert os.path.exists(manifest), f"start registered {manifest!r} as the manifest the runner appends the temp dirs its tests fill to, and a runner that cannot append to it leaves every one of them behind after the suite"
    runner = spawn_runner(argv, manifest)
    watch = Watch(runner, memory)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda s, _f: os.kill(runner, s) if watch.runner_status is None else None)
    return watch, manifest


def note_platform_blindness():
    note = "suite-supervisor: on darwin a process that left the run's group cannot be seen — an Apple-built binary hides its environment from ps and there is no child subreaper — so a green run here does not prove nothing leaked\n"
    assert isinstance(sys.platform, str) and sys.platform != "", f"note_platform_blindness branches on sys.platform = {sys.platform!r}, and a platform that is not a non-empty string would leave the caveat unprinted on the machine that most needs it"
    assert note.rstrip("\n") and sys.stderr.writable(), f"note_platform_blindness prints {len(note)} character(s) to stderr, and a stream that cannot be written would swallow the only warning that a green run here proves nothing about leaked processes"
    if sys.platform == "darwin":
        sys.stderr.write(note)


def settle(watch, manifest):
    assert watch.runner_status is not None, f"settle takes the suite's result from watch.runner_status = {watch.runner_status!r}, and a supervisor that settled before the runner was collected would hand sys.exit a None, which exits 0 — a run that leaked orphans reads as green"
    code = watch.runner_status
    if join_all(watch):
        reap_paths(manifest)
    else:
        sys.stderr.write(f"suite-supervisor: no ECHILD within {JOIN_BOUND_S}s; nothing was deleted; leaked pids: {sorted(direct_children())}\n")
        code = code or EXIT_LEAKED
    leaks = [f"pid={pid} test={owner or '(unattributed)'} by={source} cmd={cmd or '(unknown)'}" for pid, (_start, cmd, known, owner, source) in watch.orphans.items() if not known]
    sys.stderr.write(f"suite-supervisor: {watch.anonymous} unattributed orphans, ceiling {watch.ceiling}; a violation — an orphan over that ceiling or outside the baseline — fails the run\n")
    for entry in sorted(watch.baseline - watch.fired):
        sys.stderr.write(f"suite-supervisor: baseline entry {entry} produced no orphan this run\n")
    note_platform_blindness()
    if os.environ.get("SUITE_ORPHAN_CHECK") == "off":
        sys.stderr.write("suite-supervisor: orphan check DISABLED; a run that cannot see orphans is not green\n")
        code = code or EXIT_CHECK_OFF
    if leaks:
        code = EXIT_ORPHANS_AND_FAILED if code else EXIT_ORPHANS
        sys.stderr.write(f"suite-supervisor: exit {code} — {'the tests passed' if code == EXIT_ORPHANS else 'the run was already not green'} and {'this process' if len(leaks) == 1 else 'these processes'} leaked: {'; '.join(leaks)}\n")
    note_unkillable(watch.unkillable)
    assert len(leaks) <= len(watch.orphans), f"the {len(leaks)} leaks settle names are drawn from the {len(watch.orphans)} orphans the sweep recorded, and a leak that is not one of them names a process the sweep never saw and kills nobody"
    return code


def main(argv):
    assert isinstance(argv, list) and all(isinstance(a, str) for a in argv), f"main runs {argv!r} as the suite and exits with its result, and a command line whose program is not text has nothing for which to look on PATH"
    if argv and shutil.which(argv[0]) is None:
        sys.stderr.write(f"suite-supervisor: cannot run {argv[0]}\n")
        return EXIT_NO_RUNNER
    started = start(argv)
    if started is None:
        return EXIT_REFUSED
    watch, manifest = started
    while watch.runner_status is None:
        watch.sweep()
        time.sleep(POLL_S)
    code = settle(watch, manifest)
    assert isinstance(code, int), f"main exits the suite with {code!r}, and sys.exit decides what a value that is not an exit code means — the run's result would be whatever the interpreter made of it"
    if os.path.exists(manifest):
        os.unlink(manifest)
    return code


if __name__ == "__main__":
    sys.excepthook = report_crash
    sys.exit(main(sys.argv[1:]))
