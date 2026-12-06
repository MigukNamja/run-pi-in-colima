mount_table() {
  case "$target" in
    tui) cat <<'T'
<repo>|/home/agent/workspace|rw|The repository checkout the session works in. The container mounts the host main tree, so edits and commits are the human's tree.|docs/architecture/domain-map.md|exchange
<repo>/.sandcastle/models.json|/home/agent/.sandcastle-config/models.json|ro|Provider and model config copied from the host by init-repo.sh. Holds provider settings; do not echo it.|tui-run/src/tui.mts.tpl|config
<repo>/.sandcastle/advisor.json|/home/agent/.sandcastle-config/advisor.json|ro|Advisor model pick. Mounted only if the file exists.|tui-run/src/tui.mts.tpl|config
~/.agents/skills|/home/agent/.agents/skills|ro|The human's skill library. Mounted only if the folder exists. Cannot be edited from inside.|tui-run/src/tui.mts.tpl|config
~/.pi/agent/agents|/home/agent/.pi/agent/agents|ro|The human's subagent definitions for the subagent tool. Mounted only if the folder exists.|tui-run/src/tui.mts.tpl|config
T
    ;;
    afk) cat <<'T'
<repo>|/home/agent/workspace|rw|The repository tree the unattended run works in (may be a git worktree of it). Edits land in the human's repository.|docs/architecture/domain-map.md|exchange
(each path listed in <repo>/.github/scripts/human-only-paths.json)|/home/agent/workspace/<same path>|ro|Human-only files (image definitions, gates, waivers) bind-mounted read-only over the writable tree. The list lives in that JSON file and can grow. Edits to them fail.|afk-run/src/humanonlymounts.mjs|config
<repo>/.sandcastle/models.json|/home/agent/.sandcastle-config/models.json|ro|Provider and model config. Holds provider settings; do not echo it.|bin/lib/slice/afkslicelib/wiring.sh|config
<repo>/.sandcastle/advisor.json|/home/agent/.sandcastle-config/advisor.json|ro|Advisor model pick, if present.|bin/lib/slice/afkslicelib/wiring.sh|config
<repo>/.sandcastle/outbox|/home/agent/outbox|varies|Hand-off folder from the run to the host. Mode is not set by the mount entry; check mountinfo.|bin/lib/slice/afkslicelib/wiring.sh|exchange
<repo>/.sandcastle/.pi/extensions/skill-tool.ts|/home/agent/.pi/agent/extensions/skill-tool.ts|ro|Review-chain: the skill tool extension. Sourced from the repo checkout; the run refuses to start if it is missing.|afk-run/src/humanonlymounts.mjs|config
<repo>/.sandcastle/.pi/extensions/subagent|/home/agent/.pi/agent/extensions/subagent|ro|Review-chain: the subagent extension.|afk-run/src/humanonlymounts.mjs|config
~/.agents/skills/code-review|/home/agent/.agents/skills/code-review|ro|Review-chain: the code-review skill only, not the whole skill library.|afk-run/src/humanonlymounts.mjs|config
~/.pi/agent/agents/reviewer.md|/home/agent/.pi/agent/agents/reviewer.md|ro|Review-chain: the reviewer subagent definition only.|afk-run/src/humanonlymounts.mjs|config
T
    ;;
    cezar) cat <<'T'
~/.cezar/cockpit|/state|rw|The cockpit data volume: cezar state, pi-agent config and gh config rendered by the launcher. Names only are listed here; auth files exist but are never listed.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-mounts.mjs|config
~/.cezar/repos|/repos|rw|Shared repos folder, created by the launcher if absent. Repos cloned here are also on the Mac. Shared by default because Colima mounts the home directory read-write; mounts: in ~/.colima/default/colima.yaml adds folders outside it. The launcher's sentinel probe refuses to start if the folder is not visible inside the VM; then add ~/.cezar/repos under mounts: (writable: true) plus colima restart. The agent can write it, including .git/hooks and .git/config, so the human reviews before committing or running hooks there.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-mounts.mjs|exchange
~/.cezar/scratch|/scratch|rw|The two-way drop box between the agent and the human: a script the agent wrote for the human to run on the Mac, and the log that script writes back. Mounted only when the folder exists on the Mac; the launcher never creates it. Shared by default because Colima mounts the home directory read-write; mounts: in ~/.colima/default/colima.yaml adds folders outside it. When the folder exists but is not visible inside the VM the launcher refuses to start; then add ~/.cezar/scratch under mounts: (writable: true) plus colima restart. Treat what lands there as untrusted until the human has read it.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-mounts.mjs|exchange
~/.agents/skills|/home/cezar/.agents/skills|ro|The human's skill library. Mounted only if it exists.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-mounts.mjs|config
~/cezar-work/<repo name>/clone|/work/<repo name>|varies|Launcher-owned clone of the repo (<repo name> is the repo folder name). rw in the running container and the repo-setup step, ro in the bundle-take step, rw at /work in the seed step.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-setup.mjs|launcher
~/cezar-work/<repo name>/.seed-XXXXXX|/seed|ro|Seed step only: temporary folder holding seed.bundle, a git bundle of the host repo used to create the clone. Removed afterwards. Container has no network.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-clone.mjs|launcher
~/cezar-work/<repo name>/.take-XXXXXX|/out|rw|Take step only: temporary folder where the container writes take.bundle for the launcher to fetch. Removed afterwards. No network.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-take.mjs|launcher
<repo>/vito/cezar|/vito/vito/cezar|ro|Repo-setup step only: launcher sources the setup script reads.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-setup.mjs|launcher
<repo>/bin/lib|/vito/bin/lib|ro|Repo-setup step only: shell helpers the setup script reads.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-setup.mjs|launcher
<repo>/afk-run/src/afksync/afksync-base.mjs|/vito/afk-run/src/afksync/afksync-base.mjs|ro|Repo-setup step only: helper the setup script reads.|vito/cezar-launch/src/cezarlaunch/cezarlaunch-setup.mjs|launcher
<proxy CA dir>|/ca|ro|Mounted into the credential-proxy container, not the agent container: the CA certificate and private key the proxy signs with. Never an exchange folder.|vito/credential-proxy/src/vitoproxy/vitoproxy-lifecycle.mjs|proxy
~/.cache/run-pi-in-colima/logs/vito-proxy/<run id>|/var/log/vitoproxy|rw|Proxy sidecar logs. Mounted into the proxy container, not the agent container.|vito/credential-proxy/src/vitoproxy/vitoproxy-lifecycle.mjs|proxy
T
    ;;
  esac
}

image_note() {
  case "$target" in
    tui) echo "Documentation, not probed. Built from bin/lib/slice/tpl/Dockerfile.tpl: node:22-bookworm, apt tools, gh, tmux, gitleaks, repowise, the pi CLI, extensions baked from .pi/extensions and .pi/agent into /home/agent/.pi/agent. Runs as the agent user, WORKDIR /home/agent, entrypoint sandcastle-entrypoint.sh. Image files are not editable host files." ;;
    afk) echo "Documentation, not probed. Built from bin/lib/slice/tpl/Dockerfile.afk.tpl: node:22-bookworm, apt tools, gh, gitleaks, repowise, the pi CLI, and the repo npm dependencies baked in. Runs as the agent user, WORKDIR /home/agent, entrypoint sandcastle-entrypoint.sh." ;;
    cezar) echo "Documentation, not probed. Built from vito/cezar-image/Dockerfile: node:22-bookworm, bash git jq curl gh python3, the pi CLI, gitleaks, cezar built into /opt/cezar, entrypoint /opt/entry/cezarimage-entry.mjs, runs as user cezar (uid 10001), WORKDIR /work. Short-lived steps run read-only root fs with all capabilities dropped and a tmpfs /tmp." ;;
  esac
}

expand_host() {
  case "$1" in
    "~"/*) printf '%s' "$HOME${1#\~}" ;;
    *) printf '%s' "$1" ;;
  esac
}

handoff_lines() {
  case "$target" in
    tui)
      print -r -- "The human repo on macOS is $repo_host. It is the same folder as /home/agent/workspace in the container: one read-write bind mount. A file written at /home/agent/workspace/P appears on the Mac at $repo_host/P right away, and the reverse."
      print -r -- "Script handoff folder: /home/agent/workspace/.scratch (Mac: $repo_host/.scratch). Gitignored, never committed. Write scripts, documents, code and generated files there for the human to pick up."
      print -r -- "Output folder to read back: /home/agent/workspace/tmp (Mac: $repo_host/tmp). Gitignored. Have each script write its output to a log file in tmp/, then read that file after the human reports it ran."
      print -r -- "The agent cannot run host scripts. The human runs them on the Mac with zsh, for example: zsh $repo_host/.scratch/NAME.sh. Write for macOS: zsh or the bash version listed under Toolchains (the system /bin/bash may be older), BSD userland, no GNU-only flags. State preconditions in the script header and keep it short enough to review."
      print -r -- "Other tracked repo files are also read-write, but do not leave tracked edits uncommitted on the main tree: commit to a branch or stash."
      print -r -- "Only the repo folder is shared. The home folder tilde means the human home on the Mac and /home/agent inside the container. Host paths outside the repo are not reachable."
      ;;
    afk)
      print -r -- "The human repo on macOS is $repo_host. The unattended run works in /home/agent/workspace, which may be a git worktree rather than the main tree, so gitignored scratch such as .scratch and tmp may not be shared with the Mac. Do not rely on them."
      print -r -- "Outbound channel to the human side: /home/agent/outbox (Mac: $repo_host/.sandcastle/outbox). Read-write mode must be checked in /proc/self/mountinfo. Use it for the artifacts the run hands back."
      print -r -- "Committed work is the main handoff: commit on the run branch and the launcher lands it. Human-only paths listed above are read-only."
      print -r -- "The agent cannot run host scripts. Anything that needs the Mac must be written as a ticket comment or outbox file for the human."
      ;;
    cezar)
      print -r -- "Script handoff folder: /scratch (Mac: the .cezar/scratch folder in the human home). It is mounted only when that folder exists on the Mac, so check it before relying on it: a script written there is a file the human runs on the Mac, and the log the script writes belongs in the same folder for the agent to read back."
      print -r -- "Cockpit state at /state (Mac: the .cezar/cockpit folder in the human home) is read-write but holds rendered credentials config, so never use it as a drop box. The repository .scratch and tmp folders are gitignored scratch that the Mac does not see."
      print -r -- "Code leaves the container as a git bundle written to /out by the launcher take step, or through the launcher-owned clone at /work/<repo name> (Mac: the cezar-work folder in the human home)."
      print -r -- "The agent cannot run host scripts. Ask the human, who runs them on the Mac with zsh."
      ;;
  esac
}
exchange_lines() {
  local m dir
  for m in rw ro varies; do
    case "$m" in
      rw) dir="TWO-WAY: the agent writes here and you read it on the Mac; you write on the Mac and the agent reads it" ;;
      ro) dir="ONE-WAY: you put files here on the Mac and the agent reads them; the agent cannot write" ;;
      *) dir="VARIES by step: check /proc/self/mountinfo" ;;
    esac
    mount_table | awk -F'|' -v m="$m" '$3==m' | while IFS='|' read -r host cont mode what src kind; do
      h=${host//\<repo\>/$repo_host}
      case "$kind" in
        exchange) d="$dir" ;;
        config) d="CONFIG, not a drop folder: set up on the Mac for the agent to consume. Do not write to it unless its description says so" ;;
        launcher) d="LAUNCHER-MANAGED, not a drop folder: the launcher fills and reads it during its own steps" ;;
        *) d="PROXY CONTAINER ONLY, not visible to the agent and not a drop folder" ;;
      esac
      print -r -- "[$mode] Mac $h  <->  container $cont. $d. $what"
    done
  done
}
all_lines() {
  print -r -- "EVERY MOUNT, rw first, then ro, then varies. Only lines marked TWO-WAY or ONE-WAY are exchange folders; CONFIG, LAUNCHER-MANAGED and PROXY lines are listed for completeness:"
  exchange_lines
  handoff_lines
}
