help_text() {
  cat <<'HELP'
cezar.sh - run Cezar detached and control it

usage: bash vito/cezar-launch/cezar.sh [--dry-run] <command>
       bash vito/cezar-launch/cezar.sh -h | --help

commands:
  start     preflight (docker, keyring package, clean fork tree, free port,
            lease), then launch Cezar in the background and wait until the
            container exists and the port answers (spinner on a TTY, plain
            lines otherwise); a second start keeps one instance. Before
            launching it removes leftover launcher containers and networks
            (vito-cezar-rN, vito-cezar-pub-rN, vito-proxy-rN, vito-net-rN),
            one log line each; with a launcher or such a container running it
            removes nothing and says so
  stop      SIGTERM the launcher, wait for it and for the cockpit container to
            exit (never SIGKILL), then remove every leftover launcher container and
            network (same names as start), also when the launcher was already
            dead; exit 1 only naming a resource that survives
  restart   stop, then start; refuses to start if stop left anything
  status    print launcher, container, port, lease and stray launcher resources (read-only)
  attach    docker attach to the running cockpit container (Ctrl-C detaches, the cockpit keeps running)

options:
  -h, --help   print this help and exit 0
  --dry-run    read-only preflight for the command: reports what it would do (including what the sweep would remove) and
               checks the script's own preconditions (launcher file, node,
               writable state dir, pidfile state, docker reachable). It starts,
               signals and removes nothing. It does NOT check the image, the
               keychain or secrets, so a passing dry run does not prove a live
               start will succeed. A start dry run does run the start preflight.

exit codes:
  0  done (status: running); dry run: every check passed
  1  the command failed (start refused, died or timed out; stop could not remove a leftover
     or timed out; status: launcher, container, port and lease disagree)
  2  usage error
  3  not running (status: everything agrees it is stopped; attach)
  4  dry run: at least one check failed

files:
  tmp/cezar.pid, tmp/cezar.log   (dir overridable with CEZAR_STATE_DIR)

environment:
  VITO_GRANTS        comma-separated grant names; replaces the default grants
                     (GH_GIT ANTHROPIC_API_KEY GH_API GREENPT_API_KEY
                     TENSORX_API_KEY SPLASH_API_KEY OMLX_API_KEY, plus BRAVE_API_KEY while web is on);
                     with web on, a replacement list must name BRAVE_API_KEY
  VITO_EMBED         host:port of the host embeddings server (default
                     host.docker.internal:8080); empty turns the route off
  VITO_SYSTEMONE     host:port of the host decision-model server (default
                     host.docker.internal:8009); empty turns the route off
  VITO_OMLX          host:port of the host oMLX server (default
                     host.docker.internal:8005); empty turns the route off
  VITO_SEARXNG       host:port of the host SearXNG server (default
                     host.docker.internal:8888); empty turns the route off
                     and web search stays strict-Brave
  CEZAR_WEB          0 starts without --web (Brave web search is on by default)
  CEZAR_TAILNET      1 (the default; 0 or empty turns it off) starts the cockpit in tailnet hosted mode: renders
                     CEZ_HOSTED=1, CEZ_REMOTE=1 and CEZ_TERMINAL=1 into the container, and
                     checks Tailscale Serve before starting, refusing with the cause when the binary is
                     absent, Tailscale is signed out, or no rule maps 8443 to 4321 (the repair is
                     tailscale serve --bg --https=8443 4321); on success prints the URL to open from a
                     tailnet device: https://<this Mac>.ts.net:8443. Per start, never remembered; without
                     it the cockpit stays loopback-only (http://127.0.0.1:4321)
  CEZAR_STOP_WAIT    seconds stop waits for the launcher to exit (default 60)
  CEZAR_START_TIMEOUT  seconds start waits for container and port (default 900)
  CEZAR_PORT         port start waits on and status probes (default 4321)
  VITO_CEZAR_TREE    fork tree the preflight checks (default .scratch/cezar)
  CEZAR_LAUNCH, CEZAR_PROC_PATTERN, CEZAR_LEASE_DIR   test seams
HELP
}
