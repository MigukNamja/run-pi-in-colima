# Spec: Two-mode sandbox install (interactive + AFK)

**Status:** Draft for sign-off — wayfinder map [#1](https://github.com/MigukNamja/run-pi-in-colima/issues/1), 2026-10-17.
**Scope:** decision-complete design for the build effort. This document changes no code.
**Companions:** [ADR-0001](../adr/0001-two-coexisting-images.md) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · [ADR-0003](../adr/0003-pruned-stock-afk-posture.md) · [GLOSSARY.md](../../GLOSSARY.md)
**Research:** branches `research/stock-sandcastle-anatomy`, `research/pi-substitution`, `research/qol-extensions`, `research/key-inventory` (tickets #2–#5).

## 1. Purpose

One installer — `bin/init-repo.sh` — provisions a repo's `.sandcastle/` sandbox in two modes:

- **interactive install** (default): a human drives pi inside the sandbox via the TUI launcher.
- **AFK install** (`--afk`): unattended runs via the stock Sandcastle runner (the overnight queue-churn model).

`bin/afk-init-repo.sh` is **deleted** (ADR-0003). Standing constraints: PI-only agents (Sandcastle's `claudeCode` references are substituted with its native `pi()` provider), Colima-only Docker, keys only from `.env` (ADR-0002).

## 2. CLI surface

`bin/init-repo.sh [--afk] [flags]`:

| Flag | Interactive | AFK | Notes |
|---|---|---|---|
| `--skip-build` `--clean` `--yes` | keep | keep | mode-independent installer mechanics |
| `--model` `--thinking` | keep | keep | generator params; defaults `glm-5.3-flash` / `medium` (both modes) |
| `--issue-tracker` | keep, default `custom` | keep, default `github-issues` | AFK default brings the stock gh snippet + `GH_TOKEN` requirement |
| `--template` | dies | keep | AFK pass-through to stock `init --template`; default `blank` |
| `--gh-cli` `--greenpt-key` `--use-host-key` | dies | dies | per #6 / ADR-0002 |

## 3. Interactive install (default mode)

Flow (today's flow preserved, one structural change): checks → `.env` gate (§7) → scaffold write → Dockerfile patch blocks → extension/context sync → image build (unless `--skip-build`) → smoke tests → launcher hint. **The interactive installer no longer runs stock `init`** — it writes its scaffold directly (every file is installer-authored). Reason: stock `init` emits AFK-owned files (`main.mts`, `prompt.md`, `SETUP_ISSUE_TRACKER.md`), and the coexistence ownership rule (§5) forbids the interactive installer from touching them. This also removes the interactive path from the `init` re-run-semantics risk (§4).

**Scaffold written:** `.sandcastle/Dockerfile`, `tui.mts`, `bin/tui.sh`, `.pi/extensions/` (loose files, incl. `prompt-history.ts`), `.pi/agent/` context files (`APPEND_SYSTEM.md`, `AGENTS.md`), `models.json`, `.env.example`, `.gitignore`, `SETUP_ISSUE_TRACKER.md` (custom variant). devDeps unchanged: `@ai-hero/sandcastle`, `tsx`, `zod`.

**`tui.mts` deltas from today:** the security guard from §7 (delete the two key vars from `process.env` before `interactive()`), **and the Herdr bridge (issue #20)**: when run inside a Herdr pane (`HERDR_ENV=1` + `HERDR_PANE_ID` + `herdr` CLI on PATH — gated three ways, byte-for-byte inert otherwise), `tui.mts` sets `process.title = "pi"` (Herdr's `agent prompt` gate matches the foreground process argv0 against the agent kind) and reports `working`/`idle` to Herdr's self-reporting API (`pane report-agent`), detecting turns via fresh mtimes in the repo-local `.sandcastle/pi-sessions/` (pi 1.3.0's spinner is invisible to screen scraping — verified live). Releases the agent on exit at the launcher level (`bin/tui.sh` traps INT and runs `pane release-agent` after tsx exits — the TUI's ctrl+c teardown kills node without running JS handlers, verified; the TS-side release is best-effort; herdr's record may linger ~90s in `agent list` but `agent prompt` correctly refuses with `agent_not_ready`); no `blocked` state (Wiring 2 in the research doc is the upgrade path). Everything else as-is: `interactive()` with `branchStrategy: head`, skills mounts, `TERM`/`COLORTERM`/session-dir passthrough, loose-extension sync hook.

**Interactive image** (`sandcastle:<repo>`): `node:22-bookworm`; apt `git curl jq` **plus gh baked via the exact stock githubcli apt recipe** (identical lines to the AFK image); `ARG AGENT_UID/GID` + node→agent rename; `npm i -g @earendil-works/pi-coding-agent`; `COPY models.json` + agent-owned chown; **`COPY advisor.json`** (verified secret-free); extensions block (7 npm extensions: `@juicesharp/rpiv-ask-user-question`, `@shuhaowu/pi-tps-report`, `pi-advisor-flow`, `pi-agentsmd`, `pi-context-tools`, `pi-web-access`, `pi-web-fetch`); loose-extension COPY; context-file COPY; fd/rg/uv tools block; `WORKDIR /home/agent`; `ENTRYPOINT ["sleep", "infinity"]`.

The `--gh-cli` runtime mechanism dies entirely: `install-gh-cli.sh`, its `onSandboxReady` hook, the `ENV PATH` block, the `.cache/` gitignore line.

## 4. AFK install (`--afk`)

Flow: checks → `.env` gate (stricter: `GH_TOKEN` required) → stock `init` → rename + parameterization → image build → done.

**Generation pipeline:**

```
npx --yes @ai-hero/sandcastle init \
  --agent pi --sandbox docker --template "$TEMPLATE" \
  --issue-tracker github-issues --model "$MODEL" \
  --build-image false --install-template-deps true
mv .sandcastle/Dockerfile .sandcastle/Dockerfile.afk   # check-first, idempotent: re-run skips or overwrites deterministically; unexpected filename → fail loudly
```

**Parameterization pass** — the ONLY post-init edits to `main.mts`, all ordinary stock syntax, hand-editable afterwards:

1. `agent: pi("<model>:<thinking>")` — thinking rides the model suffix (pi-native, keeps `max` legal, `PiOptions` untouched); defaults `glm-5.3-flash:medium`.
2. `maxIterations: 3`
3. `branchStrategy: { type: "merge-to-head" }`
4. `sandbox: docker({ imageName: "sandcastle:<repo>-afk" })`
5. security guard at the top of the file: `delete process.env.GREENPT_API_KEY; delete process.env.GH_TOKEN;`
6. errored-turn exit guard after the `run()` call (#18, local mitigation for upstream #17): pi exits 0 even when the final model turn errored (`stopReason: "error"` — e.g. a 401 from a present-but-invalid key), so a run that did nothing would report success. The guard reads the captured session (`iterations[].sessionId` + the provider's `sessionStorage.readHostSession`), finds the LAST assistant message, and `process.exit(1)` when its `stopReason` is `"error"`. Wrapped in try/catch so it can never break a healthy run; removable once pi fixes print-mode exit semantics.

**"Stock posture", precisely (ADR-0003):** the AFK scaffold is init output plus the enumerated pass — no other machinery. Every pass item is a stock sandcastle/pi option, each verified: `docker({imageName})` — `index.d.ts:505`; the `:<thinking>` model suffix — pi `docs/cli.md:65-70`; `maxIterations`/`branchStrategy` — stock `run()` options, and the exact trio is what the current `.sandcastle/main.mts` already runs in production.

**Acceptance criterion (init re-run):** `init` must complete non-interactively with all flags passed — on a fresh repo *and* on re-runs over existing provisioning. The build effort verifies both; if `init` prompts or refuses on re-run, the installer detects existing provisioning and regenerates/repairs its own files without invoking `init` (the pass is deterministic over known file shapes).

**Not carried over** (stock blank has neither; accepted): `copyToWorktree`, the `npm install` hook, any hooks at all, the generated worker, hand-rolled `LIST_CMD`/`CLOSE_CMD` wiring (stock `templateArgs` replace it), the bespoke `TPL_DIR` templates.

**AFK scaffold files:** `Dockerfile.afk`, `main.mts`, `prompt.md` (stock template's), `SETUP_ISSUE_TRACKER.md` (github-issues variant), plus the shared `models.json` / `.env.example` / `.gitignore`.

**Invocation:** the installer ensures the stock-suggested npm script — `"sandcastle": "npx tsx .sandcastle/main.mts"` — exists (idempotent). A run is `npm run sandcastle`. Verified mechanic: **`run()` never builds** — the installer is the sole build point; a missing image fails loudly (`checkImageUid` → "Build it first"), and with `--skip-build` plus a missing tag the installer says so and stops.

**AFK image** (`sandcastle:<repo>-afk`): `node:22-bookworm`; apt `git curl jq`; UID/GID rename; pi; **stock gh snippet verbatim** (`ISSUE_TRACKER_TOOLS`); `COPY models.json` + chown (root-owned-dir guard comment carried over); `WORKDIR`; `ENTRYPOINT ["sleep", "infinity"]`. **Trimmed:** no extensions, no context files, no fd/rg/uv, no `advisor.json`.

## 5. Coexistence (ADR-0001)

Both modes' files live in one `.sandcastle/`. Each installer is idempotent for its own files and **never deletes the other mode's files**. Ownership:

Ownership is enforced **structurally**: the interactive installer never runs `init` and never writes AFK-owned files; the AFK installer never writes interactive-owned files. `main.mts`/`prompt.md`/`SETUP_ISSUE_TRACKER.md` are therefore always the AFK (github-issues) variants — deterministic, no last-writer races. Shared files carry identical content from either writer. Interactive-only: `Dockerfile`, `tui.mts`, `bin/tui.sh`, `.pi/` dirs. AFK-only: `Dockerfile.afk`, `main.mts`, `prompt.md`, `SETUP_ISSUE_TRACKER.md`. Shared: `models.json`, `.env`, `.env.example`, `.gitignore`.

A repo can be used interactively by day and AFK overnight with both images warm — no re-provision, no rebuild to toggle.

## 6. Key policy (ADR-0002)

**Template** (canonical, committed as `.env.example`, rewritten idempotently):

```sh
# GreenPT (OpenAI-compatible) — REQUIRED: paste a DEDICATED low-limit key.
GREENPT_API_KEY=
# GitHub token for the in-container gh CLI — required for AFK (github-issues);
# optional interactively (only needed if you switch the tracker to github-issues).
GH_TOKEN=
# TODO: add any env vars your issue tracker needs (e.g. an API token).
# See .sandcastle/SETUP_ISSUE_TRACKER.md
```

- `.env` is created from the template **only if absent** — never overwritten afterwards; values never echoed; `chmod 600` enforced every run; gitignored (stock).
- **Validation** runs immediately after flag parsing, **before any writes**: required = `GREENPT_API_KEY` (both modes) + `GH_TOKEN` (AFK; interactive only with `--issue-tracker github-issues`). Empty / missing / `PASTE_*` → die, naming the file and key(s), never the values. `--yes` does not bypass (it gates only the destructive `--clean` confirm).
- **No host-env inheritance:** both runner boundaries delete `GREENPT_API_KEY`/`GH_TOKEN` from `process.env` (§3 `tui.mts`, §4 item 5), so the dist-level per-key fallback (`file value || process.env[key]`) can never leak host values. Fail-closed: an emptied `.env` yields no key → auth error at request time, never a silent host key. The dist fallback is documented, not patched (no upstreaming).
- All `export GREENPT_API_KEY=…` instructions are removed from docs and scripts.

## 7. Models

- `.sandcastle/models.json` (renamed from `greenpt-models.json`): regenerated from the host `~/.pi/agent/models.json`; greenpt-only; secrets stripped with the literal-key guard; identical content feeds both images.
- Dockerfiles `COPY` it to `/home/agent/.pi/agent/models.json` + agent-owned chown (a root-owned dir blocks pi's `auth.json` write — carry the comment).
- pi interpolates `${GREENPT_API_KEY}` at request time; the key is never in the image or build args.
- `--thinking` validation: `off|minimal|low|medium|high|xhigh|max` (the suffix form keeps `max` legal even though the `PiOptions` type omits it).

## 8. Idempotency, `--clean`, smoke tests

- Re-runs are idempotent per mode: same files rewritten, `.env` untouched, hooks single-entry.
- `--clean` (both modes): typed `uninstall` confirmation (`--yes` skips; non-TTY without `--yes` aborts) → `rm -rf .sandcastle/` → `npm pkg delete` + prune of `@ai-hero/sandcastle`, `tsx`, `zod` → `docker rmi` hint for **both** tags (`sandcastle:<repo>`, `sandcastle:<repo>-afk`). Works without the docker daemon; warns `.env` keys + `pi-sessions/` history are unrecoverable.
- Smoke tests: interactive keeps today's post-build checks; AFK adds two cheap gates — the built image exists (`docker image inspect`) and `main.mts` parses (`node --experimental-strip-types --check`).
- **No-inheritance negative test:** with a decoy `GREENPT_API_KEY=decoy-host-value` exported on the host and the real value in `.env`, the container sees only the `.env` value; with `.env` emptied, the container sees no key at all (fail-closed). This is the mechanism that makes ADR-0002 real.
- **No secret literals:** generated files (`main.mts`, both Dockerfiles, `tui.mts`) contain no key material — grep/gitleaks gate (the models.json literal-key guard already exists).
- **Tag ownership:** the interactive build tags only `sandcastle:<repo>`, the AFK build only `sandcastle:<repo>-afk` — neither build can clobber the other's image.
- **`.env` hygiene:** 0600 (enforced every run) and gitignored (stock `.gitignore`) — asserted post-write.
- **`--clean` never touches:** host `~/.pi/`, `~/.agents/`, repo source files, git history, or anything outside `.sandcastle/` + the three devDeps. The typed-`uninstall` / `--yes` / non-TTY gate is unchanged.

## 9. Out of scope

Executing this spec (separate build effort) · migrating repos provisioned by the old afk script (re-run the installer or `--clean` first) · Docker providers other than Colima · agents other than PI · upstream fixes to `@ai-hero/sandcastle`.

## 11. Traceability

| Spec section | Source |
|---|---|
| §2 CLI surface | #6 resolution |
| §3 interactive flow/image | #6, #8, #9 + current `bin/init-repo.sh`, `.sandcastle/Dockerfile` |
| §4 AFK pipeline/pass | #7, #8, #9 + `research/pi-substitution` (rows 1–2, 16), `research/stock-sandcastle-anatomy` |
| §5 coexistence | #8 (Option B) |
| §6 key policy | #9 + `research/key-inventory` |
| §7 models | #7, #9 + host `models.json` shape |
| §8 idempotency/clean/tests | #6 (`--clean` gate) + advisor review hardening |
| ADRs 0001–0003 | #8, #9, #6/#7 |

## 12. References

Map [#1](https://github.com/MigukNamja/run-pi-in-colima/issues/1) · decisions #6–#9 (resolution comments) · research #2–#5 (branches) · ADR-0001/0002/0003 · GLOSSARY.md
