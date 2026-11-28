help_text() {
  cat <<'HELP'
cezar.sh - run Cezar detached and control it

usage: bash vito/cezar-launch/cezar.sh [--dry-run] <command>
       bash vito/cezar-launch/cezar.sh -h | --help

commands:
  start     launch Cezar in the background (a second start keeps one instance)
  stop      SIGTERM the launcher, wait for its cleanup, then fail if any
            vito-* container or network is left that was not there when
            start ran (never SIGKILL)
  restart   stop, then start
  status    print pid, log, port, container and lease
  attach    docker attach to the running cockpit container

options:
  -h, --help   print this help and exit 0
  --dry-run    read-only preflight for the command: reports what it would do and
               checks the script's own preconditions (launcher file, node,
               writable state dir, pidfile state, docker reachable). It starts,
               signals and removes nothing. It does NOT check the image, the
               keychain or secrets, a clean fork tree, the lease or the port, so
               a passing dry run does not prove a live start will succeed.

exit codes:
  0  done (status: running); dry run: every check passed
  1  the command failed (start died, stop left leftovers or timed out)
  2  usage error
  3  not running (status, attach)
  4  dry run: at least one check failed

files:
  tmp/cezar.pid, tmp/cezar.log   (dir overridable with CEZAR_STATE_DIR)

environment:
  VITO_GRANTS        comma-separated grant names; replaces the default grants
                     (GH_TOKEN ANTHROPIC_API_KEY GH_API_TOKEN GREENPT_API_KEY
                     TENSORX_API_KEY SPLASH_API_KEY)
  CEZAR_STOP_WAIT    seconds stop waits for the launcher to exit (default 60)
  CEZAR_START_WAIT   seconds start waits before confirming it is alive (default 2)
  CEZAR_PORT         port printed by status (default 4321)
  CEZAR_LAUNCH, CEZAR_PROC_PATTERN, CEZAR_LEASE_DIR   test seams
HELP
}
