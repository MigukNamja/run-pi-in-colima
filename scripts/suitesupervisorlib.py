"""The kill path and the crash guard, split out of scripts/suite-supervisor.py,
which sits at the file-length ceiling: kill_or_mark absorbs the PermissionError a
root-owned orphan raises when the sweep SIGKILLs it and remembers the pid instead
of retrying it every poll, note_unkillable reports those pids at settle, and
report_crash turns an exception that escapes the supervisor into exit 2, the
supervisor's own code, instead of the 1 a failed test also uses."""
import contextlib
import os
import signal
import sys
import traceback

EXIT_SUPERVISOR_FAILED = 2
CRASH_NOTE = "suite-supervisor: the supervisor itself raised before it could print a verdict, so this exit code is the supervisor's own and not the suite's; the traceback below names what raised\n"


def kill_or_mark(unkillable, pid):
    assert isinstance(unkillable, set), f"kill_or_mark remembers the pids it could not signal in the {type(unkillable).__name__} handed to it, and a container that is not a set raises the moment the PermissionError this function exists to absorb arrives, crashing the very sweep it protects"
    assert isinstance(pid, int) and pid > 0, f"kill_or_mark was handed pid {pid!r} to SIGKILL as an orphan the suite left behind, and a pid that is not a count of a real process reaches os.kill, which raises before the orphan is signalled"
    if pid in unkillable:
        return
    try:
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGKILL)
    except PermissionError:
        unkillable.add(pid)


def note_unkillable(unkillable):
    assert isinstance(unkillable, (set, frozenset)), f"note_unkillable reports the pids the kill path could not signal, handed {unkillable!r}, and a container that is not a set would raise when the sweep sorts it or silently report the wrong pids, hiding the leak the operator most needs to see"
    assert sys.stderr.writable(), "note_unkillable writes the unkillable pids to stderr so the operator can tell a root-owned daemon the sweep cannot kill from a test process that leaked, and a stream that cannot be written would leave that leak unexplained"
    if not unkillable:
        return
    sys.stderr.write(f"suite-supervisor: could not signal {sorted(unkillable)}; the sweep is not permitted to kill them, so they are left running and counted as leaks above\n")


def report_crash(exc_type, exc_value, exc_tb):
    assert issubclass(exc_type, BaseException), f"report_crash is the interpreter's hook for the {exc_type!r} that escaped the supervisor, and it prints that exception's traceback before exiting {EXIT_SUPERVISOR_FAILED}, so a value that is not an exception type has no traceback and the crash exits with nothing to read"
    assert CRASH_NOTE and sys.stderr.writable(), f"report_crash writes {CRASH_NOTE!r} to stderr so the operator can tell a supervisor that crashed from a suite that failed, and a stream that cannot be written would leave exit {EXIT_SUPERVISOR_FAILED} with nothing to read"
    sys.stderr.write(CRASH_NOTE)
    traceback.print_exception(exc_type, exc_value, exc_tb)
    sys.stderr.flush()
    raise SystemExit(EXIT_SUPERVISOR_FAILED)