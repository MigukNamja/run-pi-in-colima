cezar_static_lines() {
  cat <<'T'
What `clone` is: the launcher-owned git clone the Cezar agent works in. Mac path ~/cezar-work/<repo name>/clone, container path /work/<repo name> (rw in the running cockpit and repo-setup step, ro in the bundle-take step; the seed step mounts the parent at /work rw).
<repo name> is basename(resolve(<repo arg>)), the folder name of the host repo given to launch.sh; it must match [A-Za-z0-9._-]+ and not be . or .. (cloneDir in vito/cezar-launch/src/cezarlaunch/cezarlaunch-clone.mjs).
Path literals hardcoded in the code: WORK_DIRNAME cezar-work and WORK_TARGET /work and SEED_TARGET /seed (cezarlaunch-clone.mjs), workPath /work/<repo name> (cezarlaunch-setup.mjs, passed to the cockpit as VITO_WORK_DIR; the names work, default, new, settings, api, p and assets are refused), clone refs refs/vito/* and temporary refs/vito/wip, agent commits fetched to refs/vito/agent/* on the Mac repo by take.
How the clone is made: ensureClone seeds it from a git bundle of the host repo (branches, tags, HEAD, plus a stash-create commit of tracked edits as refs/vito/wip, which the seed fetches into the clone as branches refs/heads/vito/*) in a no-network container; the clone's origin is set to the host repo origin URL or removed.
Launcher entry points: bash vito/cezar-launch/launch.sh start <repo> [--sha <fork-sha>] [--proxy-options <file>] [--grant <secret>]..., bash vito/cezar-launch/launch.sh take <repo> --sha <image sha>, bash vito/cezar-launch/cezar.sh {start|stop|restart|status|attach} (pidfile tmp/cezar.pid, log tmp/cezar.log in the repo).
Parts of a run: image check (vito-cezar:<12-char fork sha>), export one-shot, credential proxy container vito-proxy-<run id> on network vito-net-<run id>, repo-setup one-shot, publish network vito-pub-<run id>, cockpit container vito-cezar-<run id>, publish container vito-cezar-pub-<run id>.
Data on the Mac: ~/.cezar/cockpit (mounted rw at /state), ~/.cezar/repos (mounted rw at /repos, shared with the container), ~/.cezar/scratch (mounted rw at /scratch when the folder exists, the two-way drop box for scripts and their logs), ~/.cezar/secrets (never mounted; grant values are never listed), ~/cezar-work/<repo name>/ (clone plus temporary .seed-XXXXXX and .take-XXXXXX).
Fork tree: VITO_CEZAR_TREE, else <repo>/.scratch/cezar; the cockpit image sha is git rev-parse refs/heads/vito there.
Authoritative description: vito/cezar-launch/README.md in the repo. Read it rather than trusting this summary.
T
}
cezar_clone_line() {
  local d=$1 name=$2 br dirty refs
  if [ ! -d "$d/clone/.git" ]; then
    printf '%s\n' "~/cezar-work/$name: no clone"
    return
  fi
  br=$(with_timeout git -C "$d/clone" rev-parse --abbrev-ref HEAD 2>/dev/null | head -n 1 | clean)
  dirty=$(with_timeout git -C "$d/clone" status --porcelain --untracked-files=no 2>/dev/null | wc -l | tr -d ' ')
  [ "$dirty" = 0 ] && dirty=no || dirty=yes
  refs=$(with_timeout git -C "$d/clone" for-each-ref --format='%(refname)' refs/vito refs/heads/vito 2>/dev/null | head -n 20 | clean | tr '\n' ' ')
  printf '%s\n' "~/cezar-work/$name: clone exists, branch $br, tracked edits: $dirty, refs/vito: ${refs:-none}"
}
cezar_work_lines() {
  local base="$HOME/cezar-work" d name
  if [ ! -d "$base" ] || [ -L "$base" ]; then
    printf '%s\n' "~/cezar-work: absent"
    return
  fi
  for d in "$base"/*/; do
    [ -d "$d" ] || continue
    d=${d%/}
    name=$(basename "$d")
    case "$name" in
      *[!A-Za-z0-9._-]*|.|..) continue ;;
    esac
    cezar_clone_line "$d" "$name"
  done
}
cezar_docker_lines() {
  command -v docker >/dev/null 2>&1 || return 0
  printf '%s\n' "vito containers (name, status): $(with_timeout docker ps -a --filter name=vito- --format '{{.Names}} {{.Status}}' 2>/dev/null | head -n 20 | clean | tr '\n' ';')"
  printf '%s\n' "vito networks: $(with_timeout docker network ls --filter name=vito- --format '{{.Name}}' 2>/dev/null | head -n 20 | clean | tr '\n' ' ')"
  printf '%s\n' "vito-cezar image tags: $(with_timeout docker image ls vito-cezar --format '{{.Tag}}' 2>/dev/null | head -n 10 | clean | tr '\n' ' ')"
}
cezar_fork_lines() {
  local tags=$1 r tree sha
  shift
  for r in "$@"; do
    root_is_denied "$r" && continue
    tree="$r/.scratch/cezar"
    [ -d "$tree/.git" ] || continue
    sha=$(with_timeout git -C "$tree" rev-parse refs/heads/vito 2>/dev/null | head -n 1 | cut -c1-12 | clean)
    case " $tags " in
      *" $sha "*) printf '%s\n' "fork tree $(printf '%s' "$r" | clean)/.scratch/cezar: refs/heads/vito at $sha, an image with that tag exists" ;;
      *) printf '%s\n' "fork tree $(printf '%s' "$r" | clean)/.scratch/cezar: refs/heads/vito at ${sha:-unknown}, no image with that tag" ;;
    esac
  done
}
cezar_probe_lines() {
  local tags=""
  if [ "${HP_NO_PROBE:-}" = 1 ]; then
    printf '%s\n' "Live probes: skipped (HP_NO_PROBE=1)."
    return
  fi
  printf '%s\n' "Live probes at generation time (names, counts and shas only; no URLs, file names or secrets):"
  cezar_work_lines
  cezar_docker_lines
  command -v docker >/dev/null 2>&1 && tags=$(with_timeout docker image ls vito-cezar --format '{{.Tag}}' 2>/dev/null | head -n 10 | clean | tr '\n' ' ')
  cezar_fork_lines "$tags" "$@"
}
cezar_lines() {
  [ "$target" = cezar ] || return 0
  cezar_static_lines
  cezar_probe_lines "$@"
}
