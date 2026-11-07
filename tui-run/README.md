# tui-run

The interactive runner (map service 1, seam 1 — Mac host → interactive sandbox container): the pi-session TUI wrapper that creates and owns the sandbox container, wraps the session in the image-baked `pi-work` tmux session, stages the read-only mounts, gates the container env, and owns the graceful stop path. This folder holds the runner's tracked production source in `src/` and its suites in `test/`; provisioned repos receive it rendered at `.sandcastle/tui.mts` (the tracked rendered artifact — never edited directly). The seam spans both provisioning and the runner, and this README carries the runner half only: the image build, the baked payload (entrypoint wrapper, `pi-work`, `.pi/` tree) and the config/registry staging stay provisioning's side of the seam (design record `docs/specs/container-seam-contract.md`, ADR-0030).

## What crosses the seam

- **rw bind mount:** the host repo tree at `/home/agent/workspace` (the seam-contract workspace value, ADR-0025) — the sandbox works directly in the host tree; its commits land in it.
- **ro config mounts:** `models.json` + `advisor.json` at `/home/agent/.sandcastle-config/`, staged into the container's pi config by the baked entrypoint wrapper at container start (config staging, ADR-0007) — the runner renders the mount spec, invites nothing else.
- **ro skills + agents mounts:** `~/.agents/skills` → `/home/agent/.agents/skills`; the agent registry `~/.pi/agent/agents` → `/home/agent/.pi/agent/agents` (ADR-0009 — mounted, never baked).
- **env:** exactly the store's declared forwards, planned by `planEnv`'s declared ∩ supplied with delete-before-ambient-fill (ADR-0022), plus the runner's guard deletes for the captured names (ADR-0002), a small passthrough base (`TERM`, `COLORTERM`, `TMUX_HOLD_SECS`, `TUI_NAME`), and the per-run `HERDR_*` delivery set (seam 4). No ambient inheritance anywhere.
- **network:** the per-run docker network with the `llmproxy` sidecar — the runner starts the proxy lifecycle and hands its network to the sandbox (model egress, seam 3).
- **lifecycle:** the runner creates, attaches to and stops the container; the sandbox joins the tailnet as an ephemeral node (`pi-tui-<container id>`, optional `--name` label); a graceful stop gives the image's CMD holder its logout window.

## Invariants

- Config is mounted, never baked — and never a build input (ADR-0007); the copied provider set is the host's whole provider list (ADR-0006) — this folder's source renders it, it never captures or re-derives keys.
- The container env is exactly *declared ∩ supplied* — nothing ambient survives (ADR-0002, ADR-0022).
- No raw `herdr.sock` in the container; the runner delivers only the per-run `HERDR_*` set, and the herdr channel is seam 4 (ADR-0005).
- The tailnet never blocks pi: a graceful stop logs the node out instead of riding the ~30–60 min passive window (ADR-0013); an abrupt death rides that window by design.
- Agent definitions come from the mounted registry only (ADR-0009).
- The tracked production source is this folder's `src/tui.mts.tpl` — the `.tpl` suffix is the visible render-input marker (uniform `__NAME__` placeholders), `render_template` stays the mechanism, and `test/servicefolder.test.mjs` refuses artifact-vs-render drift against the frozen golden (ADR-0030). Edit here and re-provision (`bin/init-repo.sh`); never edit `.sandcastle/tui.mts`.

## Error modes

- Missing/invalid `models.json`, missing store, or a missing forward → the launcher preflight and the runner's guard refuse fast, naming the file and the remedy (the runner exits loudly rather than launching a keyless sandbox).
- Missing agents registry → loud warning, subagents degrade to the driving session (ADR-0009) — never a silent empty registry.
- Absent or placeholder tailscale authkey → fail-closed start posture; the degraded-tailnet warning names the store file and the remedy (ADR-0020).
- Stop-path degradation → the passive window, never a hung stop (ADR-0013): teardown ends regardless, the ladder/bridge stops, and the proxy lifecycle's `finally` tears the per-run network down.

## Index

- **ADRs**: 0002 (env capture/guard order), 0006 (the copied provider set), 0007 (config staging), 0009 (agents/skills mounts), 0012 (credential helper — image side), 0013 (graceful stop), 0022 (declared ∩ supplied env), 0024 (service folders, one service at a time), 0026 (four trees stand), 0028 (`src/` + `test/`), 0030 (this folder; the rendered-with-placeholders branch).
- **Map**: `docs/architecture/domain-map.md` seam 1 (Mac host → interactive sandbox container).
- **Spec**: `docs/specs/container-seam-contract.md` (the boundary's design record; the provisioning half and the path-level values).
- **Tests**: `tui-run/test/tmuxwrap.test.mjs` (the tmux-wrap block, template ↔ rendered byte-equality plus a shimmed tmux harness), `tui-run/test/attachgate.test.mjs` (the `--attach` probe + env scrub; runs under the shared tsx probe, `test/lib/tsx-runtime.mjs`), `tui-run/test/agentsregistry.test.mjs` (the agents-mount block); guards `test/templategolden.test.mjs` (the frozen golden bytes), `test/scaffoldjs.test.mjs` (`node --check` over the render), `test/servicefolder.test.mjs` (the folder pattern + render-equivalence) and `test/testglob.test.mjs` (the npm-test sweep); consumers `test/interactiveslice.test.mjs` (the render), `test/interactivebuild.test.mjs`, `test/tsname.test.mjs`, `test/e2esmoke.test.mjs`.
- **Code, other sides of the seam**: the launcher that execs the rendered runner — `bin/tui.sh` (rendered from `bin/lib/tpl/tui.sh.tpl`, ADR-0004); the provisioning side — `bin/lib/interactiveslice.sh` (the render step), `bin/lib/tpl/Dockerfile.tpl` + `entrypoint.sh.tpl` (the image and its baked payload); the modules it imports beside itself when rendered — `.sandcastle/herdr-*.mjs` (folder `herdr/`, seam 4) and `.sandcastle/proxylifecycle.mjs` + `forwards.mjs` (folder `credential-proxy/`, seam 3).
