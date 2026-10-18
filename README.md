# AFK Overnight — pi + GreenPT + Sandcastle on colima

One installer run provisions everything (docs/specs/install-refactor.md, #24):
`bin/init-repo.sh` writes both slices — the interactive pi TUI and the
unattended AFK loop — plus both launchers (`bin/tui.sh`, `bin/afk.sh`), and
builds both images. You pick the mode purely at run time. Both share the same
Docker sandbox (colima) and key posture: a dedicated low-limit GreenPT key
lives in `.sandcastle/.env` (chmod 600, gitignored) — never exported on the
host, never inherited from host env.

## Wire up a repo (once per repo)
  bin/init-repo.sh /path/to/repo            # one run provisions both slices
Then, inside the repo:
  1. Paste a DEDICATED low-limit GreenPT key into .sandcastle/.env
     (GREENPT_API_KEY=...) — not your main key. GH_TOKEN goes in the same
     file (the AFK slice's github-issues tracker needs it). The installer
     writes the template and refuses to provision until both keys are real.
     File is chmod 600 and gitignored.
  2. Re-run the installer — it validates .env and finishes provisioning
     (both launchers, both images).
  3. AFK: edit .sandcastle/prompt.md (the task description), then dry run
     first (tiny task, maxIterations: 1 in main.mts), then walk away:
     bin/afk.sh                # build-if-needed + headless queue run

## Interactive mode (pi TUI in the sandbox)
  bin/tui.sh             # pi TUI in the container, bound to your working tree
  bin/tui.sh "prompt"    # with an initial prompt; -c / -r resume sessions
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

GitHub CLI: baked into BOTH images at build time via the stock github-issues
apt recipe (the same GITHUB_CLI_TOOLS block `sandcastle init` emits) — no
runtime download, no cache, no flag. The interactive image additionally
bakes your pi extensions, context files, and fd/ripgrep/uv; the AFK image is
the trimmed stock posture (git/curl/jq + gh + pi + models.json).

Uninstall: run bin/init-repo.sh --clean to remove everything the installer
put in the repo: the whole .sandcastle/ tree (including .env — your
pasted keys — and pi-sessions/ session history, both unrecoverable), the
bin/tui.sh + bin/afk.sh launchers (bin/init-repo.sh itself is kept), plus
the @ai-hero/sandcastle, tsx and zod devDependencies. --clean asks for typed
confirmation (non-interactive callers must pass --yes; without a TTY and
--yes it aborts). The built docker images live outside the repo; the script
prints the `docker rmi` commands for both tags.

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
name@version in NPM_EXTENSIONS if you need reproducible builds. The AFK
image (sandcastle:<repo>-afk) bakes none of this — it is the trimmed stock
posture: node:22-bookworm, git/curl/jq, gh (stock github-issues recipe), pi
and the generated models.json.

Pi context: your host ~/.pi/agent/APPEND_SYSTEM.md and AGENTS.md are copied
into .sandcastle/.pi/agent (same filenames, tracked in git), baked into the
image at pi user scope and re-synced at every TUI start (same freshness model
and in-container-edit caveat as the extensions) — so the sandbox mirrors your
local agentic setup. The image build hash covers Dockerfile + models.json
only, NOT these .md files: host edits reach the TUI via the runtime sync
without a rebuild; the image baseline refreshes on the next Dockerfile-triggered
rebuild. The AFK runner's task prompt lives in .sandcastle/prompt.md (AFK-
owned — the interactive installer never touches it). Note: keep repos under
/Users — colima doesn't share /tmp, so a repo there gets an EMPTY bind mount
in the container (both slices warn about this).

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
