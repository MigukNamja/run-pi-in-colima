help_text() {
  cat <<'HELP'
cezar.sh - run Cezar detached and control it

usage: bash vito/cezar-launch/cezar.sh [--dry-run] <command>
       bash vito/cezar-launch/cezar.sh -h | --help

commands:
  start     preflight (docker, keyring package, clean fork tree, free port,
            lease), then launch Cezar in the background and wait until the
            container exists and the port answers (spinner on a TTY, plain
            lines otherwise); a second start keeps one instance
  stop      SIGTERM the launcher, wait for it and for the cockpit container to
            exit, then always fail if any vito-* container or network is left
            that was not there when start ran (never SIGKILL)
  restart   stop, then start; refuses to start if stop left anything
  status    print launcher, container, port, lease and stray vito resources
  attach    docker attach to the running cockpit container (Ctrl-C detaches, the cockpit keeps running)

options:
  -h, --help   print this help and exit 0
  --dry-run    read-only preflight for the command: reports what it would do and
               checks the script's own preconditions (launcher file, node,
               writable state dir, pidfile state, docker reachable). It starts,
               signals and removes nothing. It does NOT check the image, the
               keychain or secrets, so a passing dry run does not prove a live
               start will succeed. A start dry run does run the start preflight.

exit codes:
  0  done (status: running); dry run: every check passed
  1  the command failed (start refused, died or timed out; stop left leftovers
     or timed out; status: launcher, container, port and lease disagree)
  2  usage error
  3  not running (status: everything agrees it is stopped; attach)
  4  dry run: at least one check failed

files:
  tmp/cezar.pid, tmp/cezar.log   (dir overridable with CEZAR_STATE_DIR)

environment:
  VITO_GRANTS        comma-separated grant names; replaces the default grants
                     (GH_GIT_COLIMA ANTHROPIC_API_KEY GH_API GREENPT_API_KEY
                     TENSORX_API_KEY SPLASH_API_KEY)
  CEZAR_STOP_WAIT    seconds stop waits for the launcher to exit (default 60)
  CEZAR_START_TIMEOUT  seconds start waits for container and port (default 900)
  CEZAR_PORT         port start waits on and status probes (default 4321)
  VITO_CEZAR_TREE    fork tree the preflight checks (default .scratch/cezar)
  CEZAR_LAUNCH, CEZAR_PROC_PATTERN, CEZAR_LEASE_DIR   test seams
HELP
}
