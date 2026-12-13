"""The ps argv and text readers the darwin half of suiteprocs.py drives.

Split out of scripts/suiteprocs.py so the process table's state stays in one
file: every function here reads text it is handed and owns no state.
"""
import subprocess
import time

PS_BOUND_S = 10.0
PS_COLS = "pid=,ppid=,stat=,lstart=,command="
PS_COLS_BARE = "pid=,ppid=,stat=,lstart="
PS_ENV_COLS = "pid=,command="
PS_ENV_CHUNK = 400
PS_GROUP_COLS = "pid=,pgid="
PS_START_FMT = "%a %b %d %H:%M:%S %Y"
SUITE_KEY = "SUITE_TEST_FILE="
SUPERVISOR_KEY = "SUITE_SUPERVISOR_PID="


def _ps_start(text):
    assert isinstance(text, str), f"_ps_start was handed {text!r}; it parses the lstart column of one ps row, and a non-text column would raise where the row is meant to be skipped"
    try:
        stamp = int(time.mktime(time.strptime(text, PS_START_FMT)))
    except ValueError:
        return 0
    assert stamp > 0, f"lstart {text!r} parsed to {stamp}; suiteprocs compares a start against the supervisor's own, and a zero start reads as older than every process it should have attributed"
    return stamp


def _ps_table(text):
    assert isinstance(text, str), f"_ps_table was handed {text!r}; it splits ps output line by line, and a non-text table would raise where the caller means to fall back to the bare columns"
    rows = {}
    for line in text.splitlines():
        parts = line.split(None, 8)
        if len(parts) < 8 or not parts[0].isdigit():
            continue
        try:
            rows[int(parts[0])] = (parts[2], _ps_start(" ".join(parts[3:8])), int(parts[1]), parts[8] if len(parts) > 8 else "")
        except ValueError:
            continue
    assert all(pid > 0 for pid in rows), f"a ps row carries a pid of 0 or less among {sorted(rows)}; the supervisor signals and reaps by pid, and pid 0 is the caller's own process group, so acting on it would take the whole suite down with it"
    return rows


def _ps_env(text):
    assert isinstance(text, str), f"_ps_env was handed {text!r}; it scans each environment for the suite keys, and a non-text answer would raise where the caller means to fall back to reading /proc"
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
    assert all(name for name in files.values()), "ps answered SUITE_TEST_FILE= with nothing after it; the supervisor reads an empty owner as none, and the orphan stays attributed to no test for the rest of the run"
    assert all(value > 0 for value in supers.values()), "ps answered a supervisor pid that is not a real pid; no process supervises pid 0, so that row matches nothing and the orphan goes unreaped"
    return files, supers


def _ps_run(argv):
    assert argv, f"_ps_run was asked to run {argv!r}; the supervisor spawns this to read the process table, and an empty argv would raise where the caller means to fall back"
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=PS_BOUND_S)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    assert isinstance(done.stdout, str), f"ps rode back {type(done.stdout).__name__} for {argv!r}; callers join and split this text, and a non-text answer raises where they mean to fall back to the bare columns"
    return done.stdout if done.returncode == 0 else None


def _ps_env_singles(chunk):
    assert chunk, f"the single-query fallback was asked about nothing; it walks pid by pid, and an empty request would report every process as queried while asking about none"
    pairs = [(pid, _ps_run(["ps", "-wwwE", "-p", str(pid), "-o", PS_ENV_COLS])) for pid in chunk]
    got = [(pid, found) for pid, found in pairs if found is not None]
    assert all(found.strip() for _pid, found in got), f"ps answered an empty environment for one of the pids asked {[pid for pid, found in got]}; _ps_owners_for counts those as queried and does not ask again, so they stay unattributed for the rest of the run"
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
    assert queried <= set(ordered), f"the owner scan marked pid(s) {sorted(queried - set(ordered))} as probed that it never asked about; the caller stops re-asking a pid once it is marked, so one marked in error is never attributed to a test"
    assert all(pid > 0 for pid in files), f"the owner scan keyed a test owner under a non-positive pid among {sorted(files)}; the supervisor reaps by pid, and 0 is the caller's own process group, so an owner keyed there belongs to nothing it can act on"
    return files, supers, queried


def _ps_groups(pids):
    assert pids, f"the group lookup was asked about nothing; each pid becomes a -p argument, and an empty request would report no orphans as ours while looking up none"
    groups, ordered = {}, sorted(pids)
    for i in range(0, len(ordered), PS_ENV_CHUNK):
        cols = ",".join(str(p) for p in ordered[i:i + PS_ENV_CHUNK])
        text = _ps_run(["ps", "-o", PS_GROUP_COLS, "-p", cols])
        for line in (text or "").splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                groups[int(parts[0])] = int(parts[1])
    assert all(pid in set(pids) for pid in groups), f"ps answered a process group for pid(s) {sorted(set(groups) - set(pids))} that were never asked about; attributing an orphan to a group the supervisor never looked up would reap a process outside its own run"
    return groups