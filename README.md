# AFK Overnight — pi + Sandcastle on colima (any pi provider)

One installer run provisions everything (docs/specs/install-refactor.md, #24):
`bin/init-repo.sh` writes both slices — the interactive pi TUI and the
unattended AFK loop — plus both launchers (`bin/tui.sh`, `bin/afk.sh`), and
builds both images. It also provisions the ephemeral shared human location
`tmp/` at the repo root (plus its root-`.gitignore` line, so it is never a
git object): the place where the agent drops finding files and reports for
you — unlike `/tmp` it survives container restarts. You pick the mode purely
at run time. Both share the same
Docker sandbox (colima) and key posture: one key per copied provider, derived
from the provider's name (`<PROVIDER>_API_KEY`), plus `GH_TOKEN`, live in the
credential-proxy store at `~/.sandcastle-secrets` (`forwards.env`
for the values the sandbox receives, `provider-keys.env` for the provider
credentials — chmod 600, outside the repo) — never exported on the host, never
inherited from host env. `bin/bootstrap-store.sh` writes the store on a fresh
host; `bin/migrate-proxy-stage1.sh` moves values over from an old
`.sandcastle/.env`.

This README is the operator's guide; the architecture underneath it — seven
services, four code trees, six seams — is mapped in
`docs/architecture/domain-map.md`, the navigator's entry point.

## Host prerequisites (all needed before any install command)

- **node + npm** — runs the installer's npm steps (devDependencies).
- **jq** — the installer parses your pi config with it (`brew install jq`).
- **colima + docker, running** — `brew install colima docker && colima start`
  (the installer builds the sandbox images with it).
- **A configured host pi with at least one provider** — the installer copies
  **every** provider in your host config into the sandbox (copy-all; any
  non-empty set is valid): `~/.pi/agent/models.json` must exist with a
  non-empty `providers` object. Each provider's `apiKey` must be an env-var
  reference (e.g. `"apiKey": "${GREENPT_API_KEY}"`, never a literal key);
  the key name is derived as `<PROVIDER>_API_KEY` — a provider named
  `tensorx` wants `TENSORX_API_KEY` in the store's `provider-keys.env`. A local server
  that needs no key declares the sentinel `"apiKey": "no key required"`
  (that exact string — it is the only spelling) and is copied without any
  key asked for. Optional but picked up when present:
  `~/.pi/agent/extensions/` (loose extensions),
  `~/.pi/agent/APPEND_SYSTEM.md` + `AGENTS.md` (context files),
  `~/.pi/agent/advisor.json`.
- **A local model server (only if one of your providers runs on this Mac)**
  — the installer translates its `localhost`/`127.0.0.1` address to
  `host.docker.internal` in the sandbox copy, and the server on the other
  end must then do two things: (1) bind where the container can reach it
  (a plain loopback bind is invisible from the container) and (2) accept
  `host.docker.internal` as its Host. The second is usually one flag at
  restart — measured on this setup's llama.cpp-style server on port 8001:
  the translated URL was refused with `Host host.docker.internal is not
  allowed` until the server was restarted with
  `--allowed-host host.docker.internal`, after which a real `pi -p` from
  inside the sandbox completed in 16 s. **Start the server before you
  launch the sandbox** — availability is the one need a local provider has
  that a hosted one does not, and a dead server is a request-time error,
  not an install-time one.
- **Recommended:** host `gh` CLI (authenticated) — the installer creates the
  `Sandcastle` issue label in your repo through it; without it you create the
  label manually or the AFK loop finds no issues. Also: a git `user.name` on
  the host (the sandbox inherits it; without it pi cannot commit inside).

## First run: clone this repo anywhere, then install into YOUR repo

The clone only needs to host the installer — location is arbitrary, even
`/tmp` (unlike the target repo, which must live under `/Users`, see below):

    git clone https://github.com/MigukNamja/run-pi-in-colima.git

Then, from anywhere, point the cloned installer at your own repo:

    /tmp/run-pi-in-colima/bin/init-repo.sh /path/to/your-repo
    # (adjust the clone path to wherever you cloned)

## Wire up a repo (one installer run + the credential store)

The whole install path, clone to launchers, in one picture:

```mermaid
flowchart TD
    A["Clone the installer repo<br/>(anywhere, even /tmp)"] --> B["Run &lt;clone&gt;/bin/init-repo.sh<br/>against your own repo"]
    B --> C["One run provisions everything: the .sandcastle/<br/>scaffold for BOTH slices (interactive + AFK),<br/>both launchers, both images"]
    C --> D["No credential-proxy store yet? Run<br/>bin/bootstrap-store.sh — it prompts for the derived<br/>provider keys (one per copied provider:<br/>&lt;PROVIDER&gt;_API_KEY) and GH_TOKEN and writes the<br/>store 0600 outside the repo"]
    D --> E["bin/tui.sh or bin/afk.sh — the launch preflight<br/>refuses until the store is live; an old<br/>.sandcastle/.env migrates via bin/migrate-proxy-stage1.sh"]
```

One run of `bin/init-repo.sh` provisions everything (docs/specs/install-refactor.md,
#24): the .sandcastle/ scaffold for BOTH slices, both launchers, and both
images. Then the keys — they live in the credential-proxy store, not the repo:

  1. Run bin/bootstrap-store.sh — one key per provider that declares an
     env-var reference, named `<PROVIDER>_API_KEY` (e.g. TENSORX_API_KEY=...),
     plus GH_TOKEN (the AFK slice's github-issues tracker needs it; it is the
     one key not derived from a provider). A keyless provider (sentinel "no
     key required") asks for nothing. Prompts are hidden-input; the store is
     written 0600 outside the repo (`~/.sandcastle-secrets/`).
  2. Interactive: bin/tui.sh (below). AFK: edit .sandcastle/prompt.md (the
     task description), then dry run first (tiny task, maxIterations: 1 in
     main.mts), then walk away:
     bin/afk.sh                # build-if-needed + headless queue run

The launchers refuse to start until the store is live (bin/bootstrap-store.sh
names it in the refusal). An old checkout that still holds a valued
`.sandcastle/.env` migrates it instead: `bin/migrate-proxy-stage1.sh` moves
the values into the store and rewrites models.json to proxy mode.

## Interactive mode (pi TUI in the sandbox) — launcher: bin/tui.sh

Implemented by the `tui-run/` service folder — `tui-run/README.md` is the
runner's contract.

How a run executes once provisioned — the mode is a run-time choice:

```mermaid
flowchart TD
    A["One bin/init-repo.sh run provisioned both slices,<br/>both launchers and both images"] --> B{"Which launcher?"}
    B -->|"default"| C["bin/tui.sh — interactive:<br/>pi TUI in the container,<br/>image sandcastle:&lt;repo&gt;"]
    B -->|"overnight"| D["bin/afk.sh — AFK:<br/>image sandcastle:&lt;repo&gt;-afk"]
    C --> E["Working tree bound — edits/commits land on your<br/>current branch; sessions persist in<br/>.sandcastle/pi-sessions/"]
    D --> F["Build-if-needed (hash-gated), then headless<br/>.sandcastle/main.mts queue: reads this repo's GitHub<br/>Issues, works them one at a time, closes each with a<br/>what-was-done comment, merges to head"]
    E --> G["Same key posture: the derived provider keys live in<br/>the credential-proxy store and reach the container via<br/>env at request time — never baked into images"]
    F --> G
```

  bin/tui.sh             # build-if-needed (hash-gated) + pi TUI in the container,
                         # bound to your working tree — ALWAYS a fresh session (#236)
  bin/tui.sh "prompt"    # with an initial prompt; -c / -r resume sessions (fresh container)
  bin/tui.sh --attach    # opt in to reattaching to the still-live sandbox pane (#234/#236)
  bin/tui.sh --name work # join the tailnet as pi-tui-work-<container id> (#242): the label is
                         # sanitized (max 4 chars, see Tailscale naming below), echoed, then
                         # exported; refuses --name + --attach and labels that clean to empty
  bin/tui.sh --rebuild   # force a TRUE rebuild even if up to date: defeats the layer
                         # cache (rmi + builder prune — prune alone reclaims 0B against a
                         # tagged image, #153) and verifies the image ID changed
Same Docker sandbox and key posture as AFK (head strategy: the container
bind-mounts your working tree — edits/commits land on your current branch).
Your host skills (~/.agents/skills) are mounted read-only into the sandbox;
host-only dependencies they reference (MCP servers, pi packages) are not
imported. Your host agent registry (~/.pi/agent/agents) is mounted read-only
too, so the baked subagent extension dispatches your own agent
definitions — a host without a registry still launches, with a warning, and
the skills that name agents degrade to the driving session. Sessions persist
in .sandcastle/pi-sessions/ (gitignored). Re-run init-repo.sh with new
--model/--thinking to change TUI defaults — no rebuild needed.

### Multi-client attach (#234, opt-in since #236): same live pane from your Mac and your phone

The sandbox pi runs inside the container's shared `pi-work` tmux session, so
several clients see ONE live pane — the TUI's full scrollback and state —
simultaneously. Since #236, attaching is OPT-IN: plain `bin/tui.sh` (with or
without `-c`/`-r`/an initial prompt) always boots a fresh container and
session; only `bin/tui.sh --attach` reattaches to a live pane:

- **Creator** (any fresh `bin/tui.sh` run — the default): boots the
  container, creates the session with pi attached from the first frame.
- **Attacher** (`bin/tui.sh --attach` while a session is live): probes
  `.sandcastle/sandbox-id`, and if that container is running with a live
  session, `docker exec`-attaches to it instead of forking a second pi or
  container (a stale record — container gone, session dead — falls through
  to a normal fresh launch, with a one-line note). Resume flags and an
  initial prompt are ignored — the running TUI wins. `--attach` combines
  with them: if nothing is live, the run falls through to a fresh session
  and the flags/prompt apply as usual.
- **Second client over SSH** (e.g. your phone on the tailnet):
  `ssh <sandbox-host> -l agent` (the sandbox host's Tailscale name; ACL
  `ssh` rules permitting — tailnet-admin console, doc-only), then
  `tmux -L pi-work attach -t pi-work`. Same pane, same session — type from
  either side.
- **Naming the sandbox on the tailnet** (#242): pass `bin/tui.sh --name work`
  and the node joins as `pi-tui-work-<container id>` — the container short ID
  stays in the name for collision safety. The label is sanitized, not
  validated: lowercased, every run of non-alphanumerics becomes one hyphen,
  truncated to the first 4 characters (`orchestrator` → `orch`, `a b c` →
  `a-b`); the sanitized label is echoed before the build so you always see
  what will be used. Only labels that clean to empty refuse. `--name` cannot
  combine with `--attach` (the name is minted at container creation), and
  `bin/afk.sh --name` accepts the same flag for surface parity — inert today,
  since the AFK image ships no tailscale binaries (#219). Two sandboxes with
  the same label still differ by their container IDs; the container hostname
  (the docker exec handle) is never touched.

Detach with `Ctrl-b d` (not ctrl+c — that kills pi): the detaching client
returns to its shell while the session — and every other client's pane —
stays live. The creating run keeps the container up while the session lives
(unlimited hold; set `TMUX_HOLD_SECS=<seconds>` in the launcher env to bound
it — note the bound is a TEARDOWN TIMER: on expiry the container closes and
any still-attached clients are dropped, so keep it generous). When pi
itself exits, the session dies, the hold ends, and the container is torn
down as usual. Consequence to know: **the creating `bin/tui.sh` process is
the container's lifeline** — quitting it (or killing the hold) ends the
session for every client; the phone's pane lives inside the Mac's run, not
beside it. And after you detach from the creating terminal, that terminal
sits silent in the foreground while the hold runs — that is the feature, not
a hang: leave it be and the session lives; ctrl+c THERE tears the session
down for everyone; to get the pane back on the Mac, just re-run
`bin/tui.sh --attach`. Window geometry follows the smallest client
(tmux default) so phone and Mac agree on one layout — the alternative,
`set -g window-size largest`, would crop the phone's view of a Mac-sized
pane instead.

**Modified Enter keys through the container:** `Shift+Enter` (newline) needs
the modified-key report to survive the whole chain — Ghostty → docker exec →
tmux → pi. Two links matter:

1. **The client terminal must be able to report modified keys.** tmux asks it
   with xterm `modifyOtherKeys` mode 2 (`CSI > 4;2m`; tmux 3.8 has no kitty
   protocol). iTerm2, VS Code (≥ 1.109.5), Ghostty, WezTerm, kitty and
   Alacritty honor it; **Terminal.app does not** — and pi's macOS-only
   modifier fallback cannot run in a Linux container — so there `Shift+Enter`
   submits like plain Enter and `Ctrl+J` is the newline key. Probe yours
   outside the container with `cat -v`: `Shift+Enter` printing `^[[13;2u` or
   `^[[27;2;13~` means it will work; a bare `^M` means it won't.
2. **tmux must enable reporting on the client.** tmux 3.8 identifies the
   terminal by its XTVERSION reply and matches built-in feature sets by
   prefix — Ghostty 1.2+ replies `libghostty …`, which no longer matches
   tmux's `ghostty ` check, so tmux skips the `extkeys` feature and never
   enables reporting (#243). The sandbox conf grants it explicitly
   (`set -as terminal-features ",xterm*:extkeys"` in the
   entrypoint-written `~/.tmux.conf`); the image's tmux 3.8 then forwards
   the client's extended form into the `CSI 13;2u` sequence pi expects —
   verified end-to-end on a scratch 3.8 server with a `libghostty`-identifying
   client (#243). An already-running container gets the grant live with
   `tmux -L pi-work set -sa terminal-features ",xterm*:extkeys"`
   followed by a detach + reattach (features are evaluated at attach).

Per-terminal settings: pi docs terminal-setup.md.

Tools: the image bakes fd, ripgrep and uv (static musl binaries, pinned: fd
10.5.0, ripgrep 15.2.0, uv 0.13.1) into pi's own tool dir
(/home/agent/.pi/agent/bin, plus /usr/local/bin symlinks) — sessions start
without pi's runtime "fd not found. Downloading..." step. uv stays baked
for ad-hoc Python tooling. Arch-detected at build time (x86_64
and aarch64; verified on an arm64 colima VM — x86_64 uses the same asset
pattern and its release assets were URL-verified).

GitHub CLI: baked into BOTH images at build time via the stock github-issues
apt recipe (the same GITHUB_CLI_TOOLS block `sandcastle init` emits) — no
runtime download, no cache, no flag. The interactive image additionally
bakes your pi extensions, context files, and fd/ripgrep/uv; the AFK image is
the trimmed stock posture (git/curl/jq + gh + pi). Neither image bakes
config: models.json and advisor.json are mounted at container start and
copied in by the image's entrypoint wrapper.

Uninstall: run bin/init-repo.sh --clean to remove everything the installer
put in the repo: the whole .sandcastle/ tree (including pi-sessions/
session history — unrecoverable), the
bin/tui.sh + bin/afk.sh launchers and the bin/lib/ launcher helpers they
ship (the authoritative shipped set lives in bin/lib/slice/shipmanifest.sh;
that module and bin/init-repo.sh itself are kept — install them and the
launchers come back on the next run), the installer-added npm scripts
(`afk`, `sandcastle` — your own script entries are kept), and the root
.dockerignore's installer-added entries (the file is removed entirely when
nothing of yours remains), plus the @ai-hero/sandcastle, tsx and zod
devDependencies. One thing survives --clean on purpose: the ephemeral shared
human location `tmp/` and its root-`.gitignore` line — tmp/ is a human
communication channel, not installer machinery (files you may not have read
are never destroyed), and removing a generic `tmp/` line could un-ignore a
tmp/ directory of your own. This is a deliberate divergence from the
installer-added .dockerignore entries, which --clean removes (marker-scoped):
those are build plumbing; --clean otherwise never touches the root
.gitignore at all. When a `tmp/` (or `tmp`, `/tmp/`, `/tmp` — including
trailing-space and CRLF variants, which git treats identically) line of
yours was already present, the installer added nothing at all.
--clean asks for typed confirmation (non-interactive
callers must pass --yes; without a TTY and --yes it aborts). The built
docker images live outside the repo; the script prints the `docker rmi`
commands for both tags.

Extensions: init-repo.sh installs your pi extensions into the sandbox, rooted
at .sandcastle/.pi/extensions (tracked in git). Four of them are repo-owned
(#184/#185/#374): herdr-agent-state.ts — the broker transport fork (#65) —
skill-tool.ts — the `skill` compatibility shim — prompt-history.ts and
subagent/. The installer provisions each from ITS OWN checkout when the repo
has none, never from the host: absent → provisioned, never clobbered, a drift
from the installer's copy warned. The fork is the hard case (herdr's updater
writes stock code to ~/.pi/agent/extensions/, and a stock copy cannot reach
the broker — the installer refuses instead of provisioning fork-less); a
missing shim only degrades (the ported skills fall back to `read` — the shim
registers the `skill` tool they mean when they say "Call the Skill tool with
`X`", loading <skills-root>/X/SKILL.md from the project's .agents/skills/
first, then ~/.agents/skills/); a missing
prompt-history.ts or subagent/ likewise degrades (no prompt history / no
subagent tool, agent rows fall back to the driving session). The reason class
is common: the repo copy is the source of truth, and a host mirror would
silently overwrite repo edits — for prompt-history.ts and subagent/ that
means the comment-stripped tracked sources get the host's commented versions
back on EVERY provisioning run, a dirty tracked file the AFK end-of-run sync
refuses (#187). The machine-local host copies (if you keep one in
~/.pi/agent/extensions/) cover every OTHER project on that machine and die
with it; only the repo copies survive onto fresh machines. All are synced into
the container at EVERY TUI start — edit them
in the repo and relaunch, no rebuild. LOOSE_EXTENSIONS, the list of genuinely
host-mirrored extensions, is EMPTY in this repo (#374) — it stays as the
extension point an installed repo can use for extensions it genuinely owns on
the host, wired through the same mirror loop. Two properties to know: the repo
dir is a SUPERSET (re-runs overwrite the listed items from the host but never
delete anything else you put there),
while the container copy is an exact MIRROR of the repo dir at each start — so
an extension removed from .sandcastle/.pi/extensions disappears from the container at the
next launch (the image baseline lingers until a rebuild), and edits made to
extensions INSIDE the container are overwritten at the next start (persist
them in the repo instead). npm pi-packages (pi-web-access,
pi-agentsmd, pi-context-tools,
@shuhaowu/pi-tps-report) are baked into
the image at build time via `pi install` (their npm deps can't be file-copied);
changing that list means a re-run + rebuild. Versions are PINNED to exactly
what your host has installed: the installer and both launchers
render `name@version` from your host's pi npm scope into the Dockerfiles, so
a host `pi update` / `pi update --extensions` re-pins the bytes at the next
launch and the hash gate rebuilds the image — the sandbox mirrors the host
after one foreground rebuild, not "latest at build time". A version that
can't be pinned (absent host install, non-semver) falls back to the bare
floating form with a stderr note — and because bare bytes don't move on a
host update, a launch-side pi-state freshness gate backstops the
hash gate: both launchers compare the host's pi/package versions against the
manifest recorded at the last verified build and route any drift through the
forced, cache-defeating rebuild path, so no host change can hide behind a
replayed layer cache. The rendered Dockerfiles are derived artifacts:
untracked, stamped by the installer with the template hash they were rendered
from (a stale stamp makes the launchers refuse until you re-run
bin/init-repo.sh), re-pinned in place at every launch — don't hand-edit them;
the templates in bin/lib/slice/tpl/ are the audit source. The AFK image
(sandcastle:<repo>-afk) bakes none of the extensions — it is the trimmed stock
posture: node:22-bookworm, git/curl/jq, gh (stock github-issues recipe), pi
— config arrives via the run-time mount, never baked.

Pi context: your host ~/.pi/agent/APPEND_SYSTEM.md and AGENTS.md are copied
into .sandcastle/.pi/agent (same filenames, tracked in git), baked into the
image at pi user scope and re-synced at every TUI start (same freshness model
and in-container-edit caveat as the extensions) — so the sandbox mirrors your
local agentic setup. The image build hash covers Dockerfile + entrypoint.sh,
NOT these .md files: host edits reach the
TUI via the runtime sync without a rebuild; the image baseline refreshes on
the next Dockerfile-triggered rebuild — which now includes host pi version
drift: a host `pi update` re-pins the rendered Dockerfiles at the
next launch and rebuilds. Config is likewise never a build
input: a provider/advisor edit takes effect on the next launch
with no rebuild — models.json and advisor.json are regenerated from your
host config on every provision and are untracked (never git objects).
The AFK runner's task prompt lives in .sandcastle/prompt.md (AFK-
owned — the interactive installer never touches it). Note: keep repos under
/Users — colima doesn't share /tmp, so a repo there gets an EMPTY bind mount
in the container (both slices warn about this).

## Herdr pane reporting (when bin/tui.sh runs inside a herdr pane)

Implemented host-side by the `herdr/` service folder — `herdr/README.md` is
the reporting plane's contract.

Running bin/tui.sh inside a herdr pane wires the sandboxed pi into herdr's
agent rows through the secure two-way Herdr channel
(docs/specs/secure-herdr-channel.md — every claim below traces to its
section):

- **What herdr shows:** the pane row is pi's real state — `working` while a
  turn runs, `idle` when settled, `blocked` when the advisor gate fires.
  Rows are sticky: a reported row persists until an explicit release, so it
  lingers on the pane even through a crash until the idle safety net (or the
  next run's first accepted report) clears it (§5.5). After a herdr restart,
  the restored pane shows the conversation but with degraded classification
  (the foreground process is sh/docker — herdr cannot read pi's in-container
  spinner) until you re-enter the wrapper with bin/tui.sh (§4.6).
- **What `blocked` means:** it surfaces only on advisor-gate events — the
  `herdr:blocked` pi-event convention. Its sole emitter in the image was
  the pi-advisor-flow package; #557 replaced that package with the
  repo-owned `.sandcastle/.pi/extensions/advisor/` extension, which does
  not emit the event, so no emitter remains until one is reintroduced.
  Tool-approval and ask-user prompts never surface as `blocked`; they read
  `idle`/`working` (§8.1, §9).
- **Automatic in-container restore:** after a herdr restart the same
  conversation is relaunched INSIDE the still-existing sandbox container
  (`pi --session` on the in-container session path) — never on the host
  (§4). The off switch is herdr's own config line
  `[session] resume_agents_on_restore = false` — set it and herdr restores
  a plain shell instead. Want this when you share the machine, or don't
  want a session's pane relaunched unattended after a restart (§4.5, §9).
- **Known limitations:** a herdr restart mid-turn loses the in-flight turn
  (pi persists session state at submission/completion, §4.7); a hard TUI
  crash leaves the pane row's last real state for up to ~1 s past the
  turn's end — the idle safety net clears it, and it lingers on a busy pane
  (§5.6); a `herdr agent prompt` timeout (`agent_prompt_stalled`) does not
  prove that no input was sent — read the agent before re-prompting (§4.1).
- **Logs:** everything the broker relays is audited to
  `.sandcastle/logs/herdr-broker.log` — one ISO-timestamped line per
  forward (method/state/seq/pane after rewrite), per rejection (bad token,
  disallowed method, bad state) and per tier transition with its
  triggering signal (§7). The in-container fork keeps an opt-in debug log:
  launch with `HERDR_FORK_DEBUG=1 bin/tui.sh` and read
  `.sandcastle/logs/herdr-fork.log` — one line per
  load/state-change/dial/marker-write; off by default (§7). The channel
  marker (`.sandcastle/channel-state`) is the channel-health surface,
  readable from both the host and the container (§5.2).
- **Troubleshooting:** start from the failure-modes table in
  docs/research/herdr-agent-detection-in-colima.md (§7 of that note), then
  the two logs above.

## AFK mode (unattended overnight) — launcher: bin/afk.sh
  bin/afk.sh             # build-if-needed (hash-gated) + headless queue run
  bin/afk.sh --name work # same label contract as bin/tui.sh (#242) — inert today: the AFK
                         # image ships no tailscale binaries (#219), the flag never reaches main.mts
  npm run afk            # alias
Reads this repo's GitHub Issues, works them one at a time (stock
github-issues tracker; label filter lives in .sandcastle/prompt.md), closes
each with a what-was-done comment, merges to head. Same key posture as the
TUI; the sandbox's one git credential is the repo-scoped fine-grained PAT
 — the run can push, so review the branch before you keep it
(below).

Implemented by the `afk-run/` service folder (queue loop, lock, end-of-run
sync) — `afk-run/README.md` is the runner's contract.

### Is the AFK queue alive? — bin/afk-doctor.sh

A scheduled AFK run that never happens is silent by construction: the
guards all live *inside* a launch, and the launch is the thing that didn't
happen. The AFK doctor answers from the host side:

  bin/afk-doctor.sh check         # one line + exit code:
                                  #   AFK queue OK — <kind:target> · preflight passes | last log <age>  (0)
                                  #   AFK QUEUE DOWN — <reason with the exact repair>   | last log <age>  (1)
                                  #   AFK QUEUE BLOCKED — <reason with the evidence>    | last log <age>  (1)
  bin/afk-doctor.sh wire          # interactive: pick the scheduler, write the pin (0600),
                                  # offer a zsh prompt hook, print a paste-ready evidence runbook
  bin/afk-doctor.sh wire --unwire # remove the prompt hook (backup kept)

- **The probe is the launcher's own preflight:** OK means the real
  `bin/afk.sh --preflight` passed — docker up, image fresh, credentials
  present — with zero side effects. `--preflight` also runs standalone on
  either launcher (`bin/afk.sh --preflight`, `bin/tui.sh --preflight`) and
  combines with nothing.
- **The scheduler pin** (`.sandcastle/afk-scheduler.pin`, written by `wire`)
  records which launchd plist or crontab line is the real queue. With a
  stale pin the doctor names both the pin's target and what discovery
  actually found — never a false OK, never a guess between two loaded
  schedulers.
- **`last log <age>`** on every line is the age of the newest
  `.sandcastle/logs/afk*.log` — how long since the queue last did anything.
- OK verdicts are cached for 10 minutes (`AFK_DOCTOR_TTL_SECONDS`); DOWN and
  BLOCKED are always re-evaluated. Every probe is bounded
  (`AFK_DOCTOR_PROBE_TIMEOUT`, default 5s). Host-only: needs launchctl or
  crontab (a machine with neither exits 2 "host-only").

## Recommended flow for large changes (wayfinder → to-spec → to-tickets → implement → code-review)

For work too big for one session, drive pi through the recommended chain
(docs/research/pocock-large-changes-workflow-tdd.md):

```mermaid
flowchart TD
    A["/wayfinder — multi-session planning:<br/>charts a map of decision tickets;<br/>plans, never builds"] --> B["/to-spec — collapses the cleared<br/>map's decisions into one spec"]
    B --> C["/to-tickets — slices the spec into<br/>tracer-bullet tickets, blockers first"]
    C --> D["/implement — one agent per ticket,<br/>TDD red-green; the AFK loop (bin/afk.sh)<br/>is this leg, one issue at a time"]
    D --> E["/code-review — reviews the diff on two axes:<br/>Standards (how this repo writes code) and Spec (does it<br/>do what the ticket asked); refactoring lives here"]
```

Every handoff is advisory — the skills recommend, the human dispatches (the
one exception: implement's own instructions close by calling code-review).
The AFK loop above is the implement leg: the tickets it consumes are the issues
`/to-tickets` (or your own triage) published. Per-edge strength, when to skip
stages, and the TDD seam gate (spec agrees the seams, then red-green per
ticket): docs/research/pocock-large-changes-workflow-tdd.md (§7 and §Applying).

## Reports (one command)

`bash bin/report.sh` (or `npm run report`) writes both reports in a single
run into `.scratch/reports/<UTC stamp>/` — machine-local, never committed:

| file | what it is |
|------|------------|
| `code-health.md` | repowise per-file scores and findings (`health --recompute --format md`) |
| `health-gate.md` | this change's findings against `origin/main` (`health check --format markdown`) |
| `complexity.txt` | `npm run complexity` — the shell-module echelon gate and baseline |
| `tests.log` | the suite as TAP, under `NODE_V8_COVERAGE` (V8 follows spawned children) |
| `coverage/` | per-file coverage tree; `js-lcov.info` is the measured .mjs lines; `--trace` adds the bash table (`summary.txt`) |
| `SUMMARY.md` | the run's verdict: one PASS/FAIL/SKIP line per step, then the artifact list |

`--only health` and `--only tests` narrow the run; `--out DIR` writes to a
directory you name. `--trace` adds the bash line tracer and its line-coverage
table — the default gives that table up and takes about one suite-length
instead of the traced run's minutes. A missing tool (repowise) SKIPS loudly
with its install line and fails nothing, matching the local CI mirror; a real
finding or a red suite exits 1.

## Security posture (report §5.2/§5.3/§6 — read before real runs)
- What enters the container via the credential-proxy store's forwards.env ->
  container env chain: one key per copied provider that declares an
  env-var reference
  (named `<PROVIDER>_API_KEY` by derivation), plus the GitHub token — the
  sandbox's ONE credential, for the GitHub API AND for git over HTTPS
 : use a fine-grained PAT with issues:read-write +
  contents:read-write (git push) + actions:read, and set its Repository
  access to Only select repositories → this repo — the installer can
  classify the token's kind but cannot see the selection, so confirm it on
  the token page
  (https://github.com/settings/personal-access-tokens): an AFK agent cannot
  otherwise see whether the CI run its own push started passed. Host
  env values are explicitly scrubbed before container start, so nothing else
  rides in through the environment. The store and the per-run model-proxy
  sidecar it feeds are implemented by the `credential-proxy/` service folder —
  `credential-proxy/README.md` is the contract of record.
- What is mounted: your working tree (bind-mounted — edits/commits land on
  your current branch), your host skills dir (~/.agents/skills, read-only),
  and your host agent registry (~/.pi/agent/agents, read-only, at
  /home/agent/.pi/agent/agents —).
- The container's git credential is this repo's fine-grained PAT and
  nothing else: the baked credential helper answers only for
  github.com, and SSH→HTTPS URL rewrites keep an SSH-shaped origin working
  over the PAT. No SSH key ships in the sandbox. It CAN push to this repo —
  so the morning review is a discipline you must keep, not a wall that
  stops you. `git log`/`git diff` before you push or merge.
- The AFK sandbox runs on an `--internal` Docker network whose only peer is
  the credential proxy sidecar (`llmproxy`), so an agent turn cannot dial the
  internet, GitHub or the host. Every launch probes that and logs one
  `AFK egress:` line per destination in `afk.log`; a mismatch refuses the
  launch. `AFK_INTERNAL_NETWORK=0` is the explicit opt-out. The container
  boundary + scoped key + no-push rule is still the data boundary. Treat repo
  content as untrusted.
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
