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
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
spec = importlib.util.spec_from_file_location("sp", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

ME, RUNNER = os.getpid(), 500
fails = []


def tally(label, ok, detail=""):
    assert isinstance(label, str) and label != "", f"a tally with no label would print a bare ok or FAIL and append nothing to the failure list, so a failing run would name no check"
    assert isinstance(ok, bool), f"tally was told {ok!r} passed; a truthy non-bool prints ok for a check that did not pass, and this fixture exits 0 on a green run"
    print(f"  [{'ok' if ok else 'FAIL'}] {label}{(' -> ' + str(detail)) if detail else ''}")
    if not ok:
        fails.append(label)


def row(pid, ppid, cmd, started=None):
    assert isinstance(pid, int) and pid > 0, f"a ps row for pid {pid!r} cannot be parsed back; suiteprocs reads the first field as the pid and matches rows on it"
    assert cmd.strip() != "", f"the row for pid {pid} carries no command; environ_owner reads the command's arguments for the supervisor key"
    stamp = time.strftime(m.PS_START_FMT, time.localtime(started)) if started else time.strftime(m.PS_START_FMT)
    return f"{pid} {ppid} S   {stamp} {cmd}"


def setrow(pid, ppid, cmd):
    line = row(pid, ppid, cmd)
    wanted = str(pid)
    assert line.startswith(f"{wanted} "), f"row() built {line!r} for pid {pid}; setrow matches entries on their first field, so a row not starting with the pid is never found and setrow appends a duplicate instead of replacing it"
    for i, entry in enumerate(table):
        if entry.split(" ", 1)[0] == wanted:
            table[i] = line
            break
    else:
        table.append(line)
    assert len({entry.split(" ", 1)[0] for entry in table}) == len(table), f"setrow left pid {wanted} in the table more than once; suiteprocs reads the first row it matches and ignores the rest, so a stale duplicate would shadow the row just written and the check would judge a process that is no longer there"


def droprow(pid):
    wanted = str(pid)
    before = len(table)
    table[:] = [entry for entry in table if entry.split(" ", 1)[0] != wanted]
    assert all(entry.split(" ", 1)[0] != wanted for entry in table), f"droprow left pid {wanted} in a {before}-row table; the next snapshot would still see it and the orphan check would judge a process meant to be gone"
    assert isinstance(pid, int) and pid > 0, f"droprow keyed the table on {pid!r}; a non-pid key removes nothing and the caller believes the process was dropped"


def group_line(argv):
    assert "-p" in argv, f"group_line was asked for the group of a call naming no pid: {argv}"
    pids = [int(p) for p in argv[argv.index("-p") + 1].split(",")]
    assert all(isinstance(p, int) and p > 0 for p in pids), f"the group call asked for pid(s) {pids}; suiteprocs looks each up in this answer and a non-pid finds no group, dropping an orphan it should have attributed"
    live = {int(line.split(" ", 1)[0]) for line in table if line.split(" ", 1)[0].isdigit()}
    answer = "\n".join(f"{pid} {groups.get(pid, 0)}" for pid in pids if pid in live)
    assert all(int(line.split(" ")[0]) in live for line in answer.splitlines()), f"group_line answered a pid the table does not carry; a pid suiteprocs cannot match to a live row is read as having no group"
    return answer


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

m._table[906] = ("S", 0, "?", "node ghost.js")
try:
    m.describe(906)
    tally("a table row with a non-integer parent is still refused", False, "describe answered")
except AssertionError:
    tally("a table row with a non-integer parent is still refused", True)

table.append(row(907, "?", "node ghost.js"))
m.snapshot_procs(memory, windows, mine)
tally("a row with a ? parent is skipped, not parsed", 907 not in m._table)
tally("a pid the table does not carry is described as unattributable",
      m.describe(907) == ("?", "?", "", "?"), m.describe(907))

tally("an unknown parent reads as unattributable, not as an orphan",
      m._ps_ours(908, "?", m._born + 60, RUNNER) is False)

sys.modules["suiteprocs"] = m
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
sys.path.append(os.path.join(ROOT, "scripts"))
spec_su = importlib.util.spec_from_file_location("su", os.path.join(ROOT, "scripts", "suite-supervisor.py"))
su = importlib.util.module_from_spec(spec_su)
spec_su.loader.exec_module(su)
setrow(910, 911, "node child.js")
setrow(911, RUNNER, "node parent.js")
m.snapshot_procs(memory, windows, mine)
droprow(911)
m.snapshot_procs(memory, windows, mine)
watch = su.Watch(RUNNER, memory)
watch.note(910)
tally("a vanished parent ends the walk unattributed, not the sweep",
      910 in watch.orphans and watch.orphans[910][4] != "parentage", watch.orphans.get(910))

# pid recycling: a pid owned by one test dies and the kernel hands the same pid to a
# different test's process. memory is never swept, so the recycled pid keeps the first
# occupant's row, and remember() inherits that stale owner into the new process's children.
# owning_test only checks the pid it is walking for reuse, never the parent it inherited from.
env.append("930 node a.js SUITE_TEST_FILE=g/a.test.mjs")
table.append(row(930, RUNNER, "node a.js", started=m._born + 10))
m.snapshot_procs(memory, windows, mine)
tally("the first occupant of the recycled pid is attributed to its own test",
      su.owning_test(memory, 930) == "g/a.test.mjs", su.owning_test(memory, 930))
droprow(930)
m.snapshot_procs(memory, windows, mine)
env[:] = [e for e in env if not e.startswith("930 ")]
env.append("930 node b.js SUITE_TEST_FILE=g/b.test.mjs")
table[:] = [e for e in table if e.split(" ", 1)[0] != "930"]
table.append(row(930, RUNNER, "node b.js", started=m._born + 60))
m.snapshot_procs(memory, windows, mine)
table.append(row(931, 930, "sleep 5"))
m.snapshot_procs(memory, windows, mine)
recycled_owner = su.owning_test(memory, 931)
tally("a child of a recycled pid is not blamed on the pid's previous test",
      recycled_owner != "g/a.test.mjs", recycled_owner)

print("PASS" if not fails else f"FAIL ({', '.join(fails)})")
sys.exit(1 if fails else 0)