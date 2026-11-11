# Spec: Two-mode sandbox install (interactive + AFK)

**Status:** Draft for sign-off — wayfinder map [#1](https://github.com/MigukNamja/run-pi-in-colima/issues/1), 2026-10-17 · amended 2026-10-18, issue #24 (single provisioning).
**Scope:** decision-complete design for the build effort. This document changes no code.
**Companions:** [ADR-0001](../adr/0001-two-coexisting-images.md) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · [ADR-0003](../adr/0003-afk-scaffold-posture.md) · [GLOSSARY.md](../../GLOSSARY.md)
**Research:** branches `research/stock-sandcastle-anatomy`, `research/pi-substitution`, `research/qol-extensions`, `research/key-inventory` (tickets #2–#5).

## 1. Purpose

One installer — `bin/init-repo.sh` — provisions a repo's `.sandcastle/` sandbox in **one run** (single provisioning, #24; ADR-0001 amendment): the run writes BOTH slices and BOTH launchers, and builds BOTH images. The interactive/AFK differentiation does not exist at install time — it is a pure run-time choice between the launchers:

- **interactive slice** (launched via `bin/tui.sh`): a human drives pi inside the sandbox via the TUI launcher.
- **AFK slice** (launched via `bin/afk.sh`): unattended runs via the stock Sandcastle runner (the overnight queue-churn model).

`bin/afk-init-repo.sh` is **deleted** (ADR-0003); the `--afk` install-mode flag is **retired** (#24 — it dies with a pointer to the single-provisioning flow). Standing constraints: PI-only agents (Sandcastle's `claudeCode` references are substituted with its native `pi()` provider), Colima-only Docker, keys only from the credential-proxy store (ADR-0002 as amended by ADR-0020/#357).

## 2. CLI surface

`bin/init-repo.sh [flags]` — one provisioning, both slices (#24):

| Flag | Scope | Notes |
|---|---|---|
| `--skip-build` `--clean` `--yes` | whole install | installer mechanics (`--skip-build` skips BOTH image builds; `bin/afk.sh` still build-if-needed at launch) |
| `--model` `--thinking` | both slices | generator params; defaults `glm-5.3-flash` / `medium` |
| `--issue-tracker` | AFK slice | passed to stock init; default `github-issues` (stock gh snippet) |
| `--template` | AFK slice | pass-through to stock `init --template`; default `blank` |
| `--afk` | — | retired (#24): dies with a pointer to the single-provisioning flow |
| `--gh-cli` `--greenpt-key` `--use-host-key` | — | die (per #6 / ADR-0002) |

## 3. Interactive slice

Provisioned by EVERY installer run — there is no install-time mode (#24). Within the single run, this slice's writer never runs stock `init` — it writes its files directly (every file is installer-authored). Reason: stock `init` emits AFK-owned files (`main.mts`, `prompt.md`, `SETUP_ISSUE_TRACKER.md`), and the slice-ownership rule (§5) forbids the interactive-slice writer from touching them. This also removes this slice from the `init` re-run-semantics risk (§4). Flow position: shared checks → key gate (§6) → devDependencies → AFK-slice provisioning (§4) → this slice's scaffold write → extension/context sync; both image builds follow.

**Scaffold written:** `.sandcastle/Dockerfile`, `tui.mts`, `bin/tui.sh`, `.pi/extensions/` (loose files, incl. `prompt-history.ts`), `.pi/agent/` context files (`APPEND_SYSTEM.md`, `AGENTS.md`), `models.json`, `.gitignore`, `SETUP_ISSUE_TRACKER.md` (custom variant). devDeps unchanged: `@ai-hero/sandcastle`, `tsx`, `zod`.

**`tui.mts` deltas from today:** the security guard from §7 (delete the two key vars from `process.env` before `interactive()`), **and the Herdr bridge (issue #20)**: when run inside a Herdr pane (`HERDR_ENV=1` + `HERDR_PANE_ID` + `herdr` CLI on PATH — gated three ways, byte-for-byte inert otherwise), `tui.mts` sets `process.title = "pi"` (Herdr's `agent prompt` gate matches the foreground process argv0 against the agent kind) and reports `working`/`idle` to Herdr's self-reporting API (`pane report-agent`), detecting turns via fresh mtimes in the repo-local `.sandcastle/pi-sessions/` (pi 1.3.0's spinner is invisible to screen scraping — verified live). Releases the agent on exit at the launcher level (`bin/tui.sh` traps INT and runs `pane release-agent` after tsx exits — the TUI's ctrl+c teardown kills node without running JS handlers, verified; the TS-side release is best-effort; herdr's record may linger ~90s in `agent list` but `agent prompt` correctly refuses with `agent_not_ready`); no `blocked` state (Wiring 2 in the research doc is the upgrade path). Everything else as-is: `interactive()` with `branchStrategy: head`, skills mounts, `TERM`/`COLORTERM`/session-dir passthrough, loose-extension sync hook.

**Interactive image** (`sandcastle:<repo>`): `node:22-bookworm`; apt `git curl jq` **plus gh baked via the exact stock githubcli apt recipe** (identical lines to the AFK image); `ARG AGENT_UID/GID` + node→agent rename; `npm i -g @earendil-works/pi-coding-agent`; `COPY models.json` + agent-owned chown; **`COPY advisor.json`** (verified secret-free); extensions block (4 npm extensions: `@shuhaowu/pi-tps-report`, `pi-agentsmd`, `pi-context-tools`, `pi-web-access` — the questionnaire tool moved to the repo-owned `.sandcastle/.pi/extensions/ask-user-question.ts` payload file, #556; the advisor tools likewise replaced by the repo-owned `.sandcastle/.pi/extensions/advisor/` payload, #557); loose-extension COPY; context-file COPY; fd/rg/uv tools block; `WORKDIR /home/agent`; `ENTRYPOINT ["sleep", "infinity"]`.

The `--gh-cli` runtime mechanism dies entirely: `install-gh-cli.sh`, its `onSandboxReady` hook, the `ENV PATH` block, the `.cache/` gitignore line.

## 4. AFK slice

Provisioned by EVERY installer run — the `--afk` flag that used to select this path is retired (#24). Flow position: shared checks → key gate (§6) → devDependencies → stock `init` in a scratch dir → rename + parameterization → AFK image build → interactive slice (§3).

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
2. `maxIterations: 20`
3. `branchStrategy: { type: "merge-to-head" }`
4. `sandbox: docker({ imageName: "sandcastle:<repo>-afk" })`
5. security guard at the top of the file: `delete process.env.GREENPT_API_KEY; delete process.env.GH_TOKEN;`
6. errored-turn exit guard after the `run()` call (#18, local mitigation for upstream #17): pi exits 0 even when the final model turn errored (`stopReason: "error"` — e.g. a 401 from a present-but-invalid key), so a run that did nothing would report success. The guard reads the captured session (`iterations[].sessionId` + the provider's `sessionStorage.readHostSession`), finds the LAST assistant message, and `process.exit(1)` when its `stopReason` is `"error"`. Wrapped in try/catch so it can never break a healthy run; removable once pi fixes print-mode exit semantics.

**Stock base, precisely (ADR-0003):** the AFK scaffold is init output plus the enumerated pass. Every pass item is a stock sandcastle/pi option, each verified: `docker({imageName})` — `index.d.ts:505`; the `:<thinking>` model suffix — pi `docs/cli.md:65-70`; `maxIterations`/`branchStrategy` — stock `run()` options, and the exact trio is what the current `.sandcastle/main.mts` already runs in production. Deviations from this base are permitted where a stock seam cannot serve the loop (the first: #508's sandbox setup hook), and each is bespoke code the repo maintains (ADR-0003, amended 2026-11-09).

**Acceptance criterion (init re-run):** `init` must complete non-interactively with all flags passed — on a fresh repo *and* on re-runs over existing provisioning. The build effort verifies both; if `init` prompts or refuses on re-run, the installer detects existing provisioning and regenerates/repairs its own files without invoking `init` (the pass is deterministic over known file shapes).

**Not carried over** (stock blank has neither; accepted): `copyToWorktree`, the `npm install` hook, any hooks at all, the generated worker, hand-rolled `LIST_CMD`/`CLOSE_CMD` wiring (stock `templateArgs` replace it), the bespoke `TPL_DIR` templates.

**AFK scaffold files:** `Dockerfile.afk`, `main.mts`, `prompt.md` (stock template's), `SETUP_ISSUE_TRACKER.md` (github-issues variant), plus the shared `models.json` / `.gitignore`.

**Invocation:** the installer ensures the stock-suggested npm script — `"sandcastle": "npx tsx .sandcastle/main.mts"` — exists (idempotent). A run is `npm run sandcastle`. Verified mechanic: **`run()` never builds** — the installer and `bin/afk.sh` (build-if-needed, hash-gated) are the build points; a missing image fails loudly at run time (`checkImageUid` → "Build it first"), and with `--skip-build` the installer warns instead of aborting (#24 — the launcher self-heals the missing AFK image at launch).

**AFK image** (`sandcastle:<repo>-afk`): `node:22-bookworm`; apt `git curl jq`; UID/GID rename; pi; **stock gh snippet verbatim** (`ISSUE_TRACKER_TOOLS`); `COPY models.json` + chown (root-owned-dir guard comment carried over); `WORKDIR`; `ENTRYPOINT ["sleep", "infinity"]`. **Trimmed:** no extensions, no context files, no fd/rg/uv, no `advisor.json`.

## 5. Coexistence (ADR-0001, amended #24)

Both modes' files live in one `.sandcastle/`, provisioned by ONE installer run — the original per-mode installer ownership collapses into a single installer owning both slices. Slice ownership within that installer is still enforced structurally: the AFK slice comes from stock `init` (run in a scratch dir) + the enumerated pass; the interactive slice is written directly and never touches AFK-owned files. `main.mts`/`prompt.md`/`SETUP_ISSUE_TRACKER.md` are therefore always the AFK (github-issues) variants when init produced them — deterministic, no last-writer races. Shared files carry identical content from either writer. Interactive-only: `Dockerfile`, `tui.mts`, `bin/tui.sh`, `.pi/` dirs. AFK-only: `Dockerfile.afk`, `main.mts`, `prompt.md`, `bin/afk.sh`, `SETUP_ISSUE_TRACKER.md` (when init emits one). Shared: `models.json`, `.gitignore`.

A repo is used interactively by day and AFK overnight with both images warm from the single install — no re-provision, no rebuild to toggle. The run-time choice is `bin/tui.sh` vs `bin/afk.sh`.

## 6. Key policy (ADR-0002, as amended by ADR-0020 and #357)

The repo carries no credential file: `.sandcastle/.env` and `.sandcastle/.env.example` are deleted outright (#357), and the credential-proxy store at `~/.sandcastle-secrets` (ADR-0020) is the one manifest and value source. The installer never writes credential material — provisioning succeeds without a store; launching does not.

- **Store layout:** `provider-keys.env` (0600) holds the provider credentials — one derived `<PROVIDER>_API_KEY` per copied provider that declares a `${…}` reference; `forwards.env` (0600) is simultaneously the launch manifest and the value source: its `NAME=value` lines name and carry everything the sandbox receives (`GH_TOKEN`, `TAILSCALE_AUTHKEY`, and any deliberate `FORWARDABLE_NAMES` addition in `.sandcastle/forwards.mjs`).
- **Writing the store:** a fresh host runs `bin/bootstrap-store.sh` — it derives the provider set from the provisioned models.json, prompts for each key with hidden input, and writes the store outside the repo. A host with a legacy `.env` runs `bin/migrate-proxy-stage1.sh` (consumes the file, moves the values, rewrites models.json to proxy mode).
- **Validation** (the key gate, when the store is live): the store's `providers.json` is version-1, `provider-keys.env` holds every derived key, and `forwards.env` supplies `GH_TOKEN`. Refusals name the store, never the values. When the store is absent the gate **warns and continues** — provisioning ships; the launchers refuse until the store exists.
- **No host-env inheritance:** both runner boundaries delete every forward name from `process.env` (§3 `tui.mts`, §4 item 5), so the dist-level per-key fallback (`file value || process.env[key]`) can never leak host values. Fail-closed: a missing forward yields no value → auth error at request time, never a silent host key. The dist fallback is documented, not patched (no upstreaming).
- A stray `.env` reappearing in a checkout is refused by name at launch (the straggler gates); it is never read by any launch path.

## 7. Models

- `.sandcastle/models.json` (renamed from `greenpt-models.json`): regenerated from the host `~/.pi/agent/models.json`; greenpt-only; secrets stripped with the literal-key guard; identical content feeds both images.
- Dockerfiles `COPY` it to `/home/agent/.pi/agent/models.json` + agent-owned chown (a root-owned dir blocks pi's `auth.json` write — carry the comment).
- pi interpolates `${GREENPT_API_KEY}` at request time; the key is never in the image or build args.
- `--thinking` validation: `off|minimal|low|medium|high|xhigh|max` (the suffix form keeps `max` legal even though the `PiOptions` type omits it).

## 8. Idempotency, `--clean`, smoke tests

- Re-runs are idempotent for the whole scaffold: same files rewritten, the store untouched (the installer never writes it), hooks single-entry.
- `--clean`: typed `uninstall` confirmation (`--yes` skips; non-TTY without `--yes` aborts) → `rm -rf .sandcastle/` → `npm pkg delete` + prune of `@ai-hero/sandcastle`, `tsx`, `zod` → `docker rmi` hint for **both** tags (`sandcastle:<repo>`, `sandcastle:<repo>-afk`). Works without the docker daemon; warns `pi-sessions/` history is unrecoverable (the credential store is outside `.sandcastle/` and is never touched by `--clean`).
- Smoke tests: the interactive build keeps today's post-build checks; the AFK build adds two cheap gates — the built image exists (`docker image inspect`) and `main.mts` parses (`node --experimental-strip-types --check`).
- **No-inheritance negative test:** with a decoy `GREENPT_API_KEY=decoy-host-value` exported on the host and the real value in the store's forwards.env, the container sees only the forwards value; with the forward absent, the container sees no key at all (fail-closed). This is the mechanism that makes ADR-0002 real.
- **No secret literals:** generated files (`main.mts`, both Dockerfiles, `tui.mts`) contain no key material — grep/gitleaks gate (the models.json literal-key guard already exists).
- **Tag ownership:** the interactive build tags only `sandcastle:<repo>`, the AFK build only `sandcastle:<repo>-afk` — neither build can clobber the other's image.
- **Store hygiene:** 0600 on every store file (enforced by the store writers and re-checked at launch) — asserted at preflight; the store is outside the repo, so gitignore is moot by construction.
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

## Amendment (2026-11-06, issue #374): the extensions set is repo-owned — no loose files remain

§3's scaffold list says `.pi/extensions/` holds "loose files, incl.
`prompt-history.ts"` — that file (and `subagent/`) was listed in
`LOOSE_EXTENSIONS` and host-mirrored verbatim onto the repo's tracked copies,
which the ADR-0016 comment strip owns: every provisioning run overwrote the
stripped sources with the host's commented versions, leaving the tracked tree
dirty (the AFK end-of-run sync then refuses, #187) and resurrecting
comment-gate findings. Amended: both entries are dropped and provisioned like
the herdr fork (§2c-bis) and skill-tool shim (§2c-ter) — a new §2c-quater
helper provisions `prompt-history.ts` and `subagent/` from the installer's
own checkout when the repo has none, never clobbers an existing copy, and
warns on drift (the drift check is recursive for the directory: `diff -rq`,
not a file-only `cmp -s`, which cannot compare directories). Severity is the
shim's warn, not the fork's die: losing one degrades the sandbox (no prompt
history / no subagent tool), it does not break provisioning, and an installer
checkout missing a source warns rather than dying. `LOOSE_EXTENSIONS` remains
as the extension point for genuinely host-mirrored extensions in other
installed repos — it is empty in this repo's installer, and the in-image
verification the build battery runs now covers the four repo-owned extension
paths (herdr fork, skill-tool shim, prompt-history.ts, subagent/) beside the
loose items it already presence-filtered.
