"""Drive scripts/suitesupervisorlib.py's kill path and crash guard against a stubbed os.kill.

Takes the module path as argv[1] and exits non-zero when any check fails. Nothing here
touches a real process: os.kill is replaced before the module runs, so the PermissionError
that only a root-owned orphan raises on SIGKILL is reproducible without root.
"""
import contextlib
import importlib.util
import io
import os
import signal
import subprocess
import sys

spec = importlib.util.spec_from_file_location("ssl", sys.argv[1])
lib = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lib)

fails = []


def verdict(label, ok):
    assert isinstance(label, str) and label != "", f"a verdict with no label would print a bare ok or FAIL and append nothing to the failure list, so a failing run would name no check"
    assert isinstance(ok, bool), f"verdict was told {ok!r} passed; a truthy non-bool prints ok for a check that did not pass, and this fixture exits 0 on a green run"
    print(f"  [{'ok' if ok else 'FAIL'}] {label}")
    if not ok:
        fails.append(label)


behaviour = {}
calls = []


def fake_kill(pid, sig):
    assert isinstance(pid, int) and pid > 0, f"fake_kill stands in for os.kill, which the sweep only calls with the pid of a real orphan, and a stub that accepted a non-pid would reproduce the PermissionError for a pid the real os.kill is never asked about"
    assert sig == signal.SIGKILL, f"fake_kill stands in for os.kill, which the sweep only calls with SIGKILL, and a stub that ignored the signal would not notice the sweep switching to a signal an orphan can actually receive"
    calls.append(pid)
    mode = behaviour.get(pid)
    if mode == "perm":
        raise PermissionError(1, "Operation not permitted")
    if mode == "gone":
        raise ProcessLookupError(3, "No such process")


real_kill = os.kill
os.kill = fake_kill

behaviour[4242] = "perm"
unkillable = set()
lib.kill_or_mark(unkillable, 4242)
verdict("a PermissionError marks the pid unkillable instead of crashing the sweep", 4242 in unkillable)

calls.clear()
lib.kill_or_mark(unkillable, 4242)
verdict("an unkillable pid is not signalled again on a later sweep", calls == [])

behaviour[4343] = "gone"
spared = set()
lib.kill_or_mark(spared, 4343)
verdict("a pid that vanished before the kill is suppressed, not marked", 4343 not in spared)

behaviour[4444] = "ok"
killed = set()
calls.clear()
lib.kill_or_mark(killed, 4444)
verdict("a killable orphan is signalled once and not marked", calls == [4444] and 4444 not in killed)

os.kill = real_kill

err = io.StringIO()
code = None
try:
    with contextlib.redirect_stderr(err):
        lib.report_crash(RuntimeError, RuntimeError("boom"), None)
except SystemExit as e:
    code = e.code
verdict("report_crash exits with the supervisor's own code, not the suite's", code == lib.EXIT_SUPERVISOR_FAILED == 2)
verdict("report_crash prints the crash note and the escaped exception", "supervisor itself raised" in err.getvalue() and "RuntimeError: boom" in err.getvalue())

err2 = io.StringIO()
with contextlib.redirect_stderr(err2):
    lib.note_unkillable({4343, 4242})
verdict("note_unkillable names the pids the sweep could not signal", "4242" in err2.getvalue() and "4343" in err2.getvalue() and "not permitted" in err2.getvalue())

err3 = io.StringIO()
with contextlib.redirect_stderr(err3):
    lib.note_unkillable(set())
verdict("note_unkillable is silent when the sweep killed everything it could", err3.getvalue() == "")

moddir = os.path.dirname(os.path.abspath(sys.argv[1]))
hook = "import sys; sys.path.insert(0, %r); import suitesupervisorlib as lib; sys.excepthook = lib.report_crash; raise RuntimeError('escaped')" % moddir
r = subprocess.run([sys.executable, "-c", hook], capture_output=True, text=True)
verdict("an exception that escapes to the interpreter exits 2 through the hook", r.returncode == 2 and "supervisor itself raised" in r.stderr and "RuntimeError: escaped" in r.stderr)

print("PASS" if not fails else f"FAIL {len(fails)}")
sys.exit(1 if fails else 0)