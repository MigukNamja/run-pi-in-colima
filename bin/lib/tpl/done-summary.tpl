
Sandbox ready — ONE provisioning, TWO launchers (the mode choice is run-time only).

  cd __REPO__
  bin/tui.sh                  # interactive: pi TUI bound to your working tree
  bin/tui.sh "fix the lint errors"   # with an initial prompt; -c resumes
  bin/afk.sh                  # AFK: build-if-needed + headless ticket-queue run
  npm run afk                 # alias for bin/afk.sh

Interactive slice:
  - The container bind-mounts THIS working tree (head strategy): edits and
    commits you make in the TUI land on your current branch directly.
  - Your host skills (~/.agents/skills) are mounted read-only into the sandbox,
    so /skill:<name> works there too. Host-only dependencies a skill needs
    (MCP servers, pi packages, tools referenced by absolute paths) are NOT
    imported — only the skill files themselves.
  - Your host agent registry (~/.pi/agent/agents) is mounted read-only too
    (ADR-0009), so the baked subagent extension dispatches your own agent
    definitions; a host without a registry launches with a warning and the
    skills that name agents (research, bug-hunter, code-review) degrade to
    the driving session.
  - Extensions live in .sandcastle/.pi/extensions (loose files, tracked in git)
    and are synced into the container at every TUI start — edit them in the
    repo and just relaunch, no rebuild. The __NPM_COUNT__ npm
    pi-packages are baked into the image; a host `pi update --extensions`
    (or `pi update`) is detected at the next bin/tui.sh / bin/afk.sh start,
    which forces a cache-defeating rebuild (#153) — no hand-run command.
  - Your pi context files (APPEND_SYSTEM.md / AGENTS.md) are copied from
    ~/.pi/agent into .sandcastle/.pi/agent (tracked in git), baked into the
    image and re-synced at every TUI start — pi loads them at user scope, so
    the sandbox mirrors your local agentic setup. (AFK's prompt.md is AFK-
    owned; this installer never touches it.)
  - Tools pi expects (fd, ripgrep, uv) are baked into the image as static
    musl binaries in pi's own tool dir (/home/agent/.pi/agent/bin) plus
    /usr/local/bin symlinks — no "fd not found. Downloading..." on session
    start. uv stays baked for ad-hoc Python tooling. Pinned
    versions: fd 10.5.0, ripgrep 15.2.0, uv 0.13.1 — bump in the script and
    re-run to upgrade (any Dockerfile change triggers a rebuild).
  - Sessions persist in .sandcastle/pi-sessions/ (gitignored), so -c / -r work
    across runs even though the container itself is ephemeral.
  - TUI defaults: model=__MODEL_REF__, thinking=__THINKING__ (qualified and
    validated against the copied provider set, #92). Re-run this script with
    different --model/--thinking to change them — no image rebuild needed.
    (Rebuild only after Dockerfile changes: npx @ai-hero/sandcastle docker build-image)
  - node_modules is ONE tree read by TWO runtimes (your host and the linux
    container), but it need not carry an esbuild binary per platform: every
    launch sets ESBUILD_BINARY_PATH per runtime — from node_modules when the
    platform package is valid, else from the version-keyed cache in
    .sandcastle/esbuild-cache that the launchers fetch once (one verified
    curl per platform per version). Never npm install/npm ci in the sandbox.

AFK slice:
  - Image: __IMAGE_AFK__ (minimal: node:22-bookworm, pi, gh, git/curl/jq —
    no extensions, context files, fd/rg/uv, or advisor.json).
  - main.mts = stock init output + the 6-item pass + the #198 wiring:
    model __MODEL_REF__:__THINKING__
    (qualified, #92),
    maxIterations 10, the launch guard (#189), branchStrategy afk/staging
    with the repo-owned end-of-run sync (#188 — merge-to-head is gone),
    sandbox pinned to docker({ imageName: "__IMAGE_AFK__" }), the host-env
    deletion guard, and the errored-turn exit deferred until after the sync
    (#18). Re-running this installer REGENERATES main.mts
    (hand-edits are lost — the installer is the sole writer of the
    stock+pass+wiring shape).
  - Task prompt: .sandcastle/prompt.md (edit it, then commit). Issues are read
    from THIS repo's GitHub Issues (the label filter lives in prompt.md; stock
    template uses "Sandcastle"); completed issues are closed with a comment
    (stock github-issues wiring).
  - Rebuilds happen only when Dockerfile.afk or entrypoint.sh changes — or
    the host's pi version drifts (ADR-0010: bin/afk.sh re-pins the CLI line
    before hashing). models.json/advisor.json are NOT build inputs
    (ADR-0007): they are mounted at container start.

Both slices:
  - Re-running this script is SAFE and picks up new features: tui.mts +
    bin/tui.sh and main.mts + bin/afk.sh are regenerated; each image rebuilds
    only when its own inputs (Dockerfile[.afk] or entrypoint.sh) changed, or
    the host's pi versions drifted (ADR-0010 re-pin at launch; ADR-0007:
    config is mounted, not baked — provider/advisor edits never rebuild).
  - Keys come only from the credential-proxy store (~/.sandcastle-secrets,
    ADR-0020 — every key the copied providers declare, plus GH_TOKEN; 0600,
    outside the repo). Host env values are never inherited.
  - The container's ONE git credential is the repo-scoped fine-grained PAT
    (GH_TOKEN from the store's forwards.env) over HTTPS (ADR-0012): the credential
    helper + SSH→HTTPS URL rewrites are baked into the images. Nothing
    account-wide rides along — keep the PAT scoped to this repo only.
  - You still review and push deliberately — the review step is procedural
    now (the sandbox CAN push), so run git log/diff before you push.
  - Treat repo content as untrusted inside the sandbox; check your
    providers' spend controls — a TUI session can burn tokens just like an
    AFK run.
NEXT_EOF
