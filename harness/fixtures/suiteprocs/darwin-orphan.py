"""Drive scripts/suiteprocs.py's darwin readers against a stubbed process table.

Takes the module path as argv[1] and exits non-zero when any check fails.
Nothing here touches a real process: ps is replaced before the module runs.
"""
from types import SimpleNamespace
import importlib.util
import os
import sys
import time

sys.platform = "darwin"
spec = importlib.util.spec_from_file_location("sp", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

ME, RUNNER = os.getpid(), 500
fails = []


def tally(label, ok, detail=""):
    print(f"  [{'ok' if ok else 'FAIL'}] {label}{(' -> ' + str(detail)) if detail else ''}")
    if not ok:
        fails.append(label)


def row(pid, ppid, cmd, started=None):
    stamp = time.strftime(m.PS_START_FMT, time.localtime(started)) if started else time.strftime(m.PS_START_FMT)
    return f"{pid} {ppid} S   {stamp} {cmd}"


def setrow(pid, ppid, cmd):
    line = row(pid, ppid, cmd)
    wanted = str(pid)
    for i, entry in enumerate(table):
        if entry.split(" ", 1)[0] == wanted:
            table[i] = line
            return
    table.append(line)


def droprow(pid):
    wanted = str(pid)
    table[:] = [entry for entry in table if entry.split(" ", 1)[0] != wanted]


def group_line(argv):
    pids = [int(p) for p in argv[argv.index("-p") + 1].split(",")]
    live = {int(line.split(" ", 1)[0]) for line in table if line.split(" ", 1)[0].isdigit()}
    return "\n".join(f"{pid} {groups.get(pid, 0)}" for pid in pids if pid in live)


def fake_run(argv, **kw):
    if any(a in ("-E", "-wwwE") for a in argv):
        assert "-o" in argv, f"env call asks ps for a format with no -o: {argv}"
        assert argv[argv.index("-o") + 1] == m.PS_ENV_COLS, f"env call has the wrong format: {argv}"
        return SimpleNamespace(returncode=0, stdout="\n".join(env))
    if "-o" in argv and argv[argv.index("-o") + 1] == m.PS_GROUP_COLS:
        assert "-p" in argv, f"group call names no pid: {argv}"
        return SimpleNamespace(returncode=0, stdout=group_line(argv))
    assert "-axo" in " ".join(argv), f"malformed table call: {argv}"
    return SimpleNamespace(returncode=0, stdout="\n".join(table))


env = ["500 node SUITE_SUPERVISOR_PID=%d SUITE_TEST_FILE=g/a.test.mjs" % ME,
       "600 node worker.js SUITE_SUPERVISOR_PID=%d SUITE_TEST_FILE=g/b.test.mjs" % ME,
       "700 node leak.js SUITE_SUPERVISOR_PID=%d SUITE_TEST_FILE=g/b.test.mjs" % ME,
       "750 node OTHER=1 NOTHING=2",
       "800 node old.js SUITE_SUPERVISOR_PID=%d SUITE_TEST_FILE=g/old.test.mjs" % ME]
table = [row(1, 0, "/sbin/launchd"), row(ME, 1, "/bin/zsh"), row(RUNNER, ME, "node --test"),
         row(600, RUNNER, "node worker.js"), row(700, RUNNER, "node leak.js"),
         row(750, 1, "node other.js"), row(800, 1, "node old.js", started=m._born - 3600)]
groups = {RUNNER: RUNNER}
m.subprocess.run = fake_run

memory, windows, mine = {}, {}, set()
m.snapshot_procs(memory, windows, mine)
setrow(700, 1, "node leak.js")
setrow(600, 1, "node worker.js")
m.snapshot_procs(memory, windows, mine)
adopted = m.adopted(RUNNER)

tally("orphan found though never seen with a live parent", 700 in adopted, sorted(adopted))
tally("the other orphan found too", 600 in adopted)
tally("the runner is never adopted", RUNNER not in adopted)
tally("our own pid is never adopted", ME not in adopted)
tally("launchd is never adopted", 1 not in adopted)
tally("launchd is in the table, as on a real machine", 1 in m._table)
tally("a keyless process we never watched is left alone", 750 not in adopted)
tally("a keyed process that started before us is left alone", 800 not in adopted)

table.append(row(900, RUNNER, "sleep 5"))
m.snapshot_procs(memory, windows, mine)
tally("a keyless child we watched while its parent lived is tracked", 900 in mine)
setrow(900, 1, "sleep 5")
m.snapshot_procs(memory, windows, mine)
tally("an orphan with no environment of its own is still adopted", 900 in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

setrow(901, 1, "sleep 5")
m.snapshot_procs(memory, windows, mine)
tally("a keyless orphan we never watched is still left alone", 901 not in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

setrow(903, 1, "sleep 5")
groups[903] = RUNNER
m.snapshot_procs(memory, windows, mine)
tally("an orphan in our group we never watched is adopted", 903 in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

setrow(904, 1, "sleep 5")
groups[904] = 4242
m.snapshot_procs(memory, windows, mine)
tally("an orphan that left our group is left alone", 904 not in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

env.append("902 sleep 5 SUITE_SUPERVISOR_PID=%d SUITE_TEST_FILE=g/a.test.mjs" % ME)
setrow(902, 1, "sleep 5")
m.snapshot_procs(memory, windows, mine)
tally("a keyed orphan we never watched is still adopted", 902 in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

droprow(700)
m.snapshot_procs(memory, windows, mine)
env[:] = [entry for entry in env if not entry.startswith("700 ")]
env.append("700 node reused.js SUITE_TEST_FILE=g/b.test.mjs")
setrow(700, 1, "node reused.js")
m.snapshot_procs(memory, windows, mine)
tally("a reused pid with no supervisor key is not adopted", 700 not in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))
table[:] = [entry if entry.split(" ", 1)[0] != "600" else
            "600 1 S  not a date at all here node worker.js" for entry in table]
m.snapshot_procs(memory, windows, mine)
tally("an unparseable start time is not adopted", 600 not in m.adopted(RUNNER), sorted(m.adopted(RUNNER)))

tally("an orphan still attributes to its test", m.environ_owner(700) == "g/b.test.mjs", m.environ_owner(700))

setrow(700, 600, "node leak.js")
setrow(600, RUNNER, "node worker.js")
m.snapshot_procs(memory, windows, mine)
tally("live descendants are not orphans", 700 not in m.adopted(RUNNER) and 600 not in m.adopted(RUNNER),
      sorted(m.adopted(RUNNER)))

start = m.describe(700)[1]
tally("a described start time is text, the only form sole_candidate can read",
      isinstance(start, str) and start.isdigit(), repr(start))

m._group = 0
droprow(RUNNER)
setrow(905, 1, "sleep 5")
groups[905] = RUNNER
m.snapshot_procs(memory, windows, mine)
tally("the runner's group is still known after the runner has exited",
      905 in m.adopted(RUNNER), sorted(m.adopted(RUNNER)))

print("PASS" if not fails else f"FAIL ({', '.join(fails)})")
sys.exit(1 if fails else 0)