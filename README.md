# AFK Overnight — pi + GreenPT + Sandcastle on colima

One installer, two modes (docs/specs/install-refactor.md):
`bin/init-repo.sh` (interactive pi TUI) and `bin/init-repo.sh --afk`
(unattended loop). Both share the same Docker sandbox (colima) and key
posture: a dedicated low-limit GreenPT key lives in `.sandcastle/.env`
(chmod 600, gitignored) — never exported on the host, never inherited from
host env.

## Wire up a repo (once per repo)
  bin/init-repo.sh /path/to/repo            # interactive TUI mode
  bin/init-repo.sh /path/to/repo --afk      # AFK unattended loop mode
Then, inside the repo:
  1. Paste a DEDICATED low-limit GreenPT key into .sandcastle/.env
     (GREENPT_API_KEY=...) — not your main key. The installer writes the
     template and refuses to provision until the key is real. File is chmod
     600 and gitignored. AFK also needs GH_TOKEN in the same file.
  2. Re-run the installer — it validates .env and finishes provisioning.
  3. AFK: dry run first (tiny task, maxIterations: 1), then walk away:
     npx tsx .sandcastle/main.mts

## Interactive mode (pi TUI in the sandbox)
  .sandcastle/pi-tui.sh             # pi TUI in the container, bound to your working tree
  .sandcastle/pi-tui.sh "prompt"    # with an initial prompt; -c / -r resume sessions
Same Docker sandbox and key posture as AFK (head strategy: the container
bind-mounts your working tree — edits/commits land on your current branch).
Your host skills (~/.agents/skills) are mounted read-only into the sandbox;
host-only dependencies they reference (MCP servers, pi packages) are not
imported. Sessions persist in .sandcastle/pi-sessions/ (gitignored). Re-run
init-repo.sh with new --model/--thinking to change TUI defaults — no rebuild
needed.

Tools: the image bakes fd, ripgrep and uv (static musl binaries, pinned: fd
10.5.0, ripgrep 15.2.0, uv 0.13.1) into pi's own tool dir
(/home/agent/.pi/agent/bin, plus /usr/local/bin symlinks) — sessions start
without pi's runtime "fd not found. Downloading..." step and web_fetch gets
its Python runner (uv) out of the box. Arch-detected at build time (x86_64
and aarch64; verified on an arm64 colima VM — x86_64 uses the same asset
pattern and its release assets were URL-verified).

GitHub CLI (opt-in): neither script installs gh by default. Pass --gh-cli to
either script and the sandbox gets gh at CONTAINER start — the latest release
is downloaded by an onSandboxReady hook (.sandcastle/install-gh-cli.sh) into
pi's tool dir, with the tarball cached in gitignored .sandcastle/.cache/gh so
repeat starts only re-extract and gh releases never require an image rebuild
(a Dockerfile ENV block puts the tool dir on PATH). Fresh downloads are
sha256-verified against the release's checksums.txt (if checksums.txt itself
is unreachable, the download proceeds unverified with a loud warning), and
offline starts use the newest cached release with no GitHub API call — an
empty cache offline means no gh for that run (the hook warns and continues). Re-run without --gh-cli to
remove it. --issue-tracker github-issues without --gh-cli prints a warning:
the scaffold's issue commands need gh inside the container.

Uninstall: run either script with --clean to remove everything the scripts
installed from the repo: the whole .sandcastle/ tree (including .env — your
pasted key — and pi-sessions/ session history, both unrecoverable) plus the
@ai-hero/sandcastle, tsx and zod devDependencies. --clean asks for typed
confirmation (non-interactive callers must pass --yes; without a TTY and
--yes it aborts). The built docker image lives outside the repo; the script
prints the `docker rmi` command for it.

Extensions: init-repo.sh installs your pi extensions into the sandbox, rooted
at .sandcastle/.pi/extensions (tracked in git). Loose files (herdr-agent-state.ts,
prompt-history.ts, subagent/) are copied from ~/.pi/agent/extensions and synced
into the container at EVERY TUI start — edit them in the repo and relaunch, no
rebuild. Two properties to know: the repo dir is a SUPERSET (re-runs overwrite
the listed items from the host but never delete anything else you put there),
while the container copy is an exact MIRROR of the repo dir at each start — so
an extension dropped from LOOSE_EXTENSIONS disappears from the container at the
next launch (the image baseline lingers until a rebuild), and edits made to
extensions INSIDE the container are overwritten at the next start (persist
them in the repo/host instead). npm pi-packages (pi-web-access, pi-web-fetch,
pi-advisor-flow, pi-agentsmd, pi-context-tools,
@juicesharp/rpiv-ask-user-question, @shuhaowu/pi-tps-report) are baked into
the image at build time via `pi install` (their npm deps can't be file-copied);
changing that list means a re-run + rebuild. Versions float to latest-matching
at build time (bare ranges, mirroring your host settings.json) — pin
name@version in NPM_EXTENSIONS if you need reproducible builds. Non-TUI flows
(afk-init-repo.sh / main.mts) see only the image-baked snapshot — the runtime
sync is a tui.mts hook. Edit the NPM_EXTENSIONS / LOOSE_EXTENSIONS arrays at
the top of bin/init-repo.sh to change what gets installed.

Pi context: the scaffold's prompt.md drives the AFK loop only — init-repo.sh
removes it (afk-init-repo.sh re-restores it from the sandcastle template if you
later run the AFK flow in the same repo). Instead, your host
~/.pi/agent/APPEND_SYSTEM.md and AGENTS.md are copied into .sandcastle/.pi/agent
(same filenames, tracked in git), baked into the image at pi user scope and
re-synced at every TUI start (same freshness model and in-container-edit caveat
as the extensions) — so the sandbox mirrors your local agentic setup. The image
build hash covers Dockerfile + models.json only, NOT these .md files: host
edits reach the TUI via the runtime sync without a rebuild; the image baseline
refreshes on the next Dockerfile-triggered rebuild (or any afk-init-repo.sh
run, which always rebuilds). Note: keep repos under /Users — colima doesn't share /tmp, so a repo
there gets an EMPTY bind mount in the container (both scripts warn about this).
Existing AFK-provisioned repos: re-run either script once to upgrade the
Dockerfile (older blocks baked a root-owned pi config dir that silently
disabled the greenpt provider inside the container), then rebuild the image.

## Security posture (report §5.2/§5.3/§6 — read before real runs)
- Only the dedicated GreenPT key enters the container, via Sandcastle's
  .sandcastle/.env -> container env chain. Nothing else is mounted.
- The container has NO push credential. You review the merged work in the
  morning and YOU push / open the PR.
- Sandcastle ships NO egress firewall (its docker lifecycle has no --cap-add
  passthrough, so init-firewall.sh can't run). The container boundary + scoped
  key + no-push rule is the data boundary. Treat repo content as untrusted.
- GreenPT billing model is not publicly documented (report gap #12) — check
  your GreenPT billing page and set whatever spend cap exists BEFORE an
  unattended run.
- Revisit colima sizing before multi-agent nights:
  colima stop && colima start --cpu 6 --memory 18

## Wake-up ping (optional, ntfy.sh — topic names are public, make it unguessable)
  npx tsx .sandcastle/main.mts; curl -d "AFK done - check runs" ntfy.sh/<unguessable-topic>

## Morning checklist (report §9)
  git log --oneline -5            # what the agent actually did
  Review the DIFF, not the summary. Then push / open the PR yourself.
