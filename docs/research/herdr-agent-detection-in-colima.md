# Research: Making Herdr recognize pi running inside the Colima sandbox

**Status:** Research note, **v2**. v1 (researcher subagent draft) recommended the `HERDR_AGENT=pi` wrapper hint as the primary mechanism; live testing on this machine **disproved that for this build**, and this version re-ranks the options around the mechanism that actually works (Herdr's self-reporting API). All corrections are grounded in the live-verification matrix in §3 — read that first if you only read one section.
**Scope:** herdr on the macOS host (client+server **0.9.3**), the [Sandcastle](https://github.com/ai-hero/sandcastle) docker sandbox under Colima (Virtualization.Framework, `mountType: virtiofs`), pi inside the container. Answers: how Herdr classifies panes as agents, what the Docker boundary breaks, which wirings make `herdr agent list` show a working pi agent, and how to verify each.
**Companions:** [docs/specs/install-refactor.md](../specs/install-refactor.md) · [ADR-0002](../adr/0002-env-single-source-no-inheritance.md) · [GLOSSARY.md](../../GLOSSARY.md)

> **IMPLEMENTED (Wiring 1, issue #20, 2026-10-17).** The host-side bridge now ships in the generated `tui.mts`. End-to-end verified on real Colima + herdr 0.9.3: pane classifies in `agent list`, `herdr agent prompt --wait` submits and settles idle, agent released on exit (launcher-level `trap INT` + post-exit `pane release-agent` in `pi-tui.sh` — the TUI's ctrl+c teardown kills the node process in a way that skips every JS handler, verified with instrumented `process.on("exit")`/signal handlers; the TS-side release stays as best-effort). Note: after release, herdr may keep the record in `agent list` showing `idle` for a while (~90s) — the consumer contract is `herdr agent prompt`, which correctly returns `agent_not_ready` immediately after TUI exit (verified). Three live discoveries correct/extend this note:
>
> 1. **Classification ≠ promptability.** `pane report-agent` classifies the pane (§3 test D confirmed), but `agent prompt` additionally validates that the pane's foreground process **argv0 matches the agent kind** (`agent_not_ready: no longer the pane foreground process` otherwise). Host pi shows argv0 `"pi"` via `process.title`; the TUI bridge therefore sets `process.title = "pi"` on its node process. With it, the prompt gate passes.
> 2. **§2's claim that reported panes are fully promptable was optimistic** — the identity gate above is real. Also §4.1's premise was partially wrong: pi 1.3.0 renders its working spinner **outside the text grid** — the detection buffer, `--source visible`, and the published manifest rules (v2026.10.01.1) are all silent during real turns (verified mid-turn). Screen scraping cannot derive `working` for pi 1.3.0 at all, even in principle.
> 3. **Working/idle detection** therefore uses the repo-local session JSONL instead: the TUI persists sessions to `.sandcastle/pi-sessions/` (in-container path = repo bind mount, host-visible), pi appends at prompt submission and message completion, so a fresh mtime (< 8 s) = a live turn. Heuristic: a turn reads `working` up to 8 s after its last append; > 8 s mid-turn model latency can read `idle`.
>
> Wiring 2 (narrow broker) remains the upgrade path for authoritative states including `blocked`.

---

## Prompt, Agent(s), and LLM(s) Used

- **Agent (harness):** `researcher` — autonomous research agent in the pi coding agent harness, launched with the repo's research skill against primary sources (herdr docs/CHANGELOG/issues, the installed integration extension source, sandcastle dist, docker/moby, colima issues, pi docs).
- **Researcher LLM:** *unverified from inside that session* — its `PI_MODEL`/`PI_PROVIDER` reads were blocked by the file-guard; the model id driving the researcher subagent is unknown.
- **Verification + correction pass (v2):** performed by the user's main pi session, **LLM `greenpt/glm-5.3-flash`** (`PI_MODEL=glm-5.3-flash`, `PI_PROVIDER=greenpt`), running inside a Herdr pane (`HERDR_ENV=1`). All §3 experiments were executed in that session on 2026-10-17. An advisor pass (`greenpt/deepseek-v4.1-flash`) reviewed the corrected conclusion; its corrections are incorporated (docs-version framing, per-element verification labels, resume-argv-on-host correctness point, narrow-relay variant).

**Research question as issued:**
> How can the pi coding agent run inside a Docker (colima) container so that Herdr recognizes it as an agent — appearing in `herdr agent list` with kind=pi, usable lifecycle states (idle/working/blocked/done), and promptable via `herdr agent prompt`? Cover (A) detection mechanics, (B) occupancy recognition of manually launched agents, (C) wirings across the docker boundary ranked by fidelity and effort, (D) TTY fidelity through `docker exec -it`, (E) verification recipes. Constraints: read-only on the user's machine.

---

## Completed

**Direct answer.** Out of the box, **no**: pi started as `docker exec -it <container> pi` (or via the repo's `.sandcastle/pi-tui.sh` → `tui.mts`) does **not** appear in `herdr agent list` on this machine — Herdr 0.9.3 sees only the host-side wrapper process (`docker`/`tsx`), and screen-manifest detection does not classify wrapped processes (verified live, §3; corroborated by the still-open upstream container gap [herdrdev/herdr Discussion #2473](https://github.com/herdrdev/herdr/discussions/2473)).

**The mechanism that works — verified live on this build** — is Herdr's documented **self-reporting API** ([Add Herdr support to your agent](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/add-herdr-support.mdx), shipped 0.9.2 per [CHANGELOG](https://raw.githubusercontent.com/herdrdev/herdr/master/CHANGELOG.md) #4687): any process that can reach the host can call

```bash
herdr pane report-agent <PANE_ID> --source <stable-id> --agent pi --state working --seq <N>
```

and the pane **immediately appears in `herdr agent list` as kind `pi`** with the reported state (§3, test D). The question becomes *who reports, from where* — two wirings:

| # | Wiring | States | `agent prompt --wait` from host | Native session restore | Effort | Verification status |
|---|--------|--------|--------------------------------|------------------------|--------|---------------------|
| 1 | **Host-side bridge**: fold a scrape→report loop into the host wrapper (`tui.mts`) — poll `herdr pane read <pane> --source detection`, match pi's published manifest rules, `report-agent` | `working`/`idle` (screen-derived); `blocked` **not** obtainable (pi's published manifest has no blocked rules) | Works when the state flips to `working` within ~5 s of submission (unverified end-to-end) | Only by crafting a **host-executable** resume argv (`docker exec … pi --resume …`) — see §4.3 | Low — one script, no image/socket changes | Primitives verified (`pane read --source detection`, `report-agent` classification); **pipeline proposed, unverified** |
| 2 | **In-container official extension + socket relay**: pass `HERDR_ENV`/`HERDR_PANE_ID`/`HERDR_SOCKET_PATH` into the container (docker exec `-e` / `tui.mts passthroughEnv`) and relay the Herdr unix socket over TCP (host socat → container socat) so pi's own `herdr-agent-state.ts` reports | Authoritative from pi itself (`idle`/`working`/`blocked`) — same channel as host pi (`agent_session.source = "herdr:pi"`) | Works, state-exact | **Broken by default** — extension reports in-container session paths/argv; host-side restore would relaunch pi *outside* the container (§4.3) | Medium — socat in image + env plumbing; or fork the repo-owned extension copy to dial TCP (§4.2b) | **Unverified end-to-end** (relay reachability, gateway address); extension transport requirements verified from source |
| — | `HERDR_AGENT=pi` wrapper hint | — | — | — | zero | **Not effective on this build** (§3 tests B/C/E) — documented in CHANGELOG 0.7.1/0.8.0 and the v0.9.3-tagged docs, but never observed to classify; re-test after herdr upgrades |
| — | herdr SSH-machine / second herdr server in the container | — | **No** — agent ids/names are scoped to one server | — | high | Rejected (§4.4) |

**Recommendation:** start with Wiring 1 (lowest risk, preserves the repo's key/env posture, no moving parts beyond one script); move to Wiring 2 only if exact pi lifecycle transitions (especially `blocked` approval detection) matter more than the added complexity, and prefer its **narrow-broker variant** (§4.2b) so the container never gets raw access to the unauthenticated Herdr socket.

---

## 1. How Herdr decides a pane hosts an agent (Question A)

### 1.1 Detection channels

Herdr detects agents "from foreground processes, screen manifests, and optional integrations" ([concepts.mdx, v0.9.3](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/concepts.mdx)):

1. **Foreground-process match** — Herdr inspects the pane's foreground process and matches known agent executables.
2. **Screen manifests** — for a *classified* pane, rules decide `idle`/`working`/`blocked` from what the agent draws ("Herdr finds the agent's process in each pane and reads the live bottom of the pane" — [agents.mdx, v0.9.3](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agents.mdx)). Bundled manifests live in the binary; remote rule updates are fetched from `https://herdr.dev/agent-detection/index.toml` (URL confirmed in the installed binary's strings) and cached; local overrides at `~/.config/herdr/agent-detection/<agent>.toml` always win.
3. **Integration/self reports** — the `herdr integration install pi` extension (`~/.pi/agent/extensions/herdr-agent-state.ts`, header `HERDR_INTEGRATION_ID=pi`, version 9) reports state over the Herdr socket (`pane.report_agent` / `pane.report_agent_session`, [socket-api.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/socket-api.mdx)). The same path is open to any agent via the CLI ([add-herdr-support.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/add-herdr-support.mdx)).

### 1.2 Classification vs. state authority — which channel wins

Two separate questions, answered by different channels:

- **"Is this pane an agent, and of what kind?"** Decided by (a) foreground-process match, or (b) **a self-report** — verified live in §3 test D: a `pane report-agent` from a host process classified an otherwise-unclassified pane as kind `pi` in `herdr agent list`. (v1 of this doc cited [issue #1998](https://github.com/herdrdev/herdr/issues/1998) — integration reports discarded on unclassified panes in 0.7.5 — as a persistent gate; the 0.9.2 self-reporting feature and this live test show that reports **do** classify panes in 0.9.3.)
- **"What is it doing?"** Integration/self reports are authoritative and override screen rules; panes with full-lifecycle reports show `screen_detection_skipped: true` in `agent list` output (observed on this machine), while the §3 test-D report did not set that flag — the two reporting shapes differ observably.

Screen detection alone (channel 2) yields for pi ([concepts.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/concepts.mdx), [agents.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agents.mdx)): `working` on a manifest match; `blocked` only on a visible approval/question UI match; `idle` as the fallback for known agents (`default_known_agent_idle_fallback`); `done` = idle-unseen (derived, server-side seen state); `unknown` = present but unclassifiable. The published remote pi manifest ([pi.toml](https://herdr.dev/agent-detection/pi.toml), version 2026.10.01.1) contains **only `working` rules** (`Working...` literal and spinner-border regexes) — no `idle` or `blocked` rules — so screen-only pi detection is: match → `working`, anything else → idle fallback.

A pi-specific wrinkle: pi also emits a Program Status Protocol (OSC 7501) with `working/blocked/done/error/idle` — but only after the terminal answers the support query, and "tmux and screen do not forward them" ([pi terminal-setup.md](https://unpkg.com/@earendil-works/pi-coding-agent/docs/terminal-setup.md)). Whether herdr consumes OSC 7501 is undocumented (unverified); the bytes pass through `docker exec` untouched, so the channel is physically available to anything reading the pane stream.

### 1.3 The wrapper/container gap

A container's PID namespace hides the agent: the host-side foreground process is the `docker` client (or sandcastle's `tsx` wrapper). [Discussion #2473](https://github.com/herdrdev/herdr/discussions/2473) (open): "I run Claude Code inside a Docker container and Herdr shows the pane as unknown. The container has its own PID namespace, so the host only sees the `docker` client."

Herdr's docs offer a hint for exactly this ([agents.mdx, v0.9.3](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agents.mdx), "VMs and sandbox wrappers"):

> On Linux and macOS, a host-visible wrapper can hide the real agent process from Herdr. Set `HERDR_AGENT=<agent>` on the wrapper command to tell Herdr which existing agent screen manifest to use. … The hint applies only to that foreground process. **Herdr cannot see it if you set it only inside a VM or container.** Avoid exporting it globally.

The [CHANGELOG](https://raw.githubusercontent.com/herdrdev/herdr/master/CHANGELOG.md) dates the hint: 0.7.1 (2026-06-24, Linux, "when `/proc` cannot expose the real command", #679) and 0.8.0 (macOS). **However, on the installed 0.9.3 build the hint was never observed to work** — §3 tests B, C and E (readable wrapper, spoofed argv[0], manifest-matching screen) all left the pane unclassified, and the standalone byte string `HERDR_AGENT` does not exist in the 22 MB binary (raw `grep -abo` finds it only as the prefix of `HERDR_AGENT_DETECTION_MANIFEST_CATALOG_URL`). Possibilities: the hint is gated to specific wrapper implementations this test could not reproduce, or absent from this build/channel. Either way, **it is not a dependable mechanism for the docker case on this machine today** — consistent with #2473 still being open. Re-test after herdr upgrades using §3 as the script; if it starts working it becomes the zero-effort Wiring 0.

---

## 2. Occupancy-based recognition and naming (Question B)

**`herdr agent start` is optional.** "Agents launched manually are detected automatically and can be addressed by pane ID" ([agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx)); Herdr tracks the recognized process occupying a pane. In the container case, "recognized" = self-reported (§1.2); once reported, the pane is a first-class agent:

- `herdr agent rename <pane-id> <name>` gives the occupant a stable alias (`[a-z][a-z0-9_-]{0,31}`, unique among live agents; cleared on exit/release/replacement).
- `herdr agent prompt <name> "..." --wait`, `agent wait`, `agent send-keys`, `agent read`, notifications, and sidebar rollups all work from the reported state.
- Release: `herdr pane release-agent <pane-id> --source <id> --agent <label> --seq <N>` clears immediately; "If your agent exits without releasing, Herdr notices once the pane is back at its idle shell prompt and clears the agent" ([add-herdr-support.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/add-herdr-support.mdx)) — a verified-documented safety net that fits the TUI exit path.
- `--seq` must strictly increase per source (timestamps work); Herdr drops stale reports. States: `idle|working|blocked|unknown` (verified from `herdr pane report-agent --help`).

---

## 3. Live verification on this machine (2026-10-17)

Executed by the main pi session (`greenpt/glm-5.3-flash`) inside Herdr, against **herdr 0.9.3 (client and server, `herdr status`)**, host macOS arm64, colima VZF/virtiofs. Scratch panes were created, used, and closed; no user panes or agents were touched.

| # | Setup | Expected if hint/screen worked | Observed |
|---|-------|-------------------------------|----------|
| A | New pane runs `printf '⠋ Working\n'; sleep 300` — screen **matches pi's published `working_literal` rule** ([pi.toml](https://herdr.dev/agent-detection/pi.toml)), no hint, foreground process `sleep` | — (control) | **Not classified**: `herdr agent get w1:p3` → `agent_not_found`. Screen match alone never classifies; process detection gates. |
| B | `HERDR_AGENT=pi bash -c "printf '⠋ Working\n'; sleep 300"` — hint on wrapper **and** manifest-matching screen | kind `pi`, `working` | **Not classified**: `agent_not_found`. |
| C | `HERDR_AGENT=pi sleep 600` (plain readable wrapper) | kind `pi`, `idle` fallback | **Not classified**: `agent_not_found`. |
| D | **`herdr pane report-agent w1:p3 --source custom:research-test --agent pi --state working`** from a host process | pane becomes an agent | **Classified immediately**: `herdr agent list` gained `w1:p3 → pi, working`; `agent get` returned full agent info. Released afterwards via `pane release-agent`. |
| E | `HERDR_AGENT=pi exec -a definitely-not-an-agent sleep 300` — spoofed argv[0] (approximates "/proc cannot expose the real command") | kind `pi` | **Not classified**: `agent_not_found`. |

Binary evidence (supporting, not load-bearing): `LC_ALL=C grep -abo 'HERDR_AGENT' ~/.local/bin/herdr` finds exactly one occurrence — the prefix of `HERDR_AGENT_DETECTION_MANIFEST_CATALOG_URL`; a standalone `HERDR_AGENT` literal (which an `std::env::var("HERDR_AGENT")` check would compile in) does not exist. Server log and `herdr status` confirm server 0.9.3 (no client/server drift).

**What this proves:** screen rules never classify; the documented wrapper hint does not classify in any configuration reproducible here; **self-reporting classifies**. What it does *not* prove: behavior under wrapper implementations like `nono`/`fence` (not installed), or any 0.9.4+ build (both scanned in the CHANGELOG — no hint/container changes listed).

---

## 4. Wiring options across the Docker boundary (Question C)

### 4.0 What the repo already does (baseline)

- The sandbox is created by sandcastle's docker provider as `docker run -d --name sandcastle-<uuid>` (`node_modules/@ai-hero/sandcastle/dist/chunk-CP3TYXZA.js`).
- The interactive TUI already runs pi through `docker exec [-it] -w <cwd> <container> <pi args>` with host stdio (same dist file) — pi's TUI renders through the container PTY into the Herdr pane; only *classification* is missing.
- The pi integration extension is **already inside the container at runtime**: `tui.mts` syncs `.sandcastle/.pi/extensions/` → `/home/agent/.pi/agent/extensions/` at every TUI start, and the repo copy is the herdr-installed extension. It is inert there by design: it gates on `HERDR_ENV === "1" && !!socketPath && !!paneId` and no-ops otherwise (extension source, `enabled()`).
- Container env already carries `PI_CODING_AGENT_SESSION_DIR=/home/agent/workspace/.sandcastle/pi-sessions` and `TERM`/`COLORTERM` passthrough (`.sandcastle/tui.mts`).

### 4.1 Wiring 1 — host-side bridge (screen scrape → self-report) — **start here**

A small host-side loop (natural home: inside `tui.mts`, which already owns the pane and the docker exec) repeatedly:

```bash
txt=$(herdr pane read "$HERDR_PANE_ID" --source detection --lines 12)
# match pi's rules (https://herdr.dev/agent-detection/pi.toml): 'Working...' or spinner-border regex
herdr pane report-agent "$HERDR_PANE_ID" --source custom:pi-colima --agent pi \
  --state "$st" --seq "$(date +%s%3N)"
# on TUI exit: herdr pane release-agent "$HERDR_PANE_ID" --source custom:pi-colima --agent pi --seq <N+1>
```

- **Verified primitives:** `pane read --source detection` exists (help output: "the plain-text bottom-buffer snapshot used for agent detection"); `report-agent` classifies panes and drives state (§3 D); release semantics documented.
- **Unverified (the pipeline as a whole):** end-to-end state transitions while the real TUI runs; whether the scrape→report cadence keeps `agent prompt --wait`'s 5-second activity gate satisfied ([agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx)).
- **Fidelity limit:** the published pi manifest has only `working` rules, so this wiring yields `working`/`idle` (fallback) but never a screen-derived `blocked`. If pi's own extension can't report (Wiring 2 not built), `blocked` approval states are unavailable.
- **Posture:** nothing crosses into the container; no socket exposure; keys stay in `.env` (ADR-0002). Cheapest to revert.

### 4.2 Wiring 2 — pi's official extension reporting from inside the container

Gives authoritative states (`blocked` included) with `agent_session.source = "herdr:pi"`. Two gaps:

**(a) Environment — easy.** The extension reads `HERDR_ENV`, `HERDR_PANE_ID`, `HERDR_SOCKET_PATH` from pi's process env. Pass them per-exec (`docker exec -e …` — [docker exec reference](https://docs.docker.com/reference/cli/docker/container/exec/)) or via `tui.mts`'s `passthroughEnv`. `$HERDR_PANE_ID` is available in the pane shell (verified on this machine).

**(b) Socket reachability — the hard part.**
- **Bind-mounting the host socket does not work through Colima/virtiofs** — pre-empting the obvious dead end: dockerd's `mkdir -p` on the bind-mount source gets `Operation not supported` ([abiosoft/colima#997](https://github.com/abiosoft/colima/issues/997), reproduced through colima 0.9.1; [#712](https://github.com/abiosoft/colima/issues/712); cross-filesystem FIFO/socket sharing broken on vz per [Discussion #1337](https://github.com/abiosoft/colima/discussions/1337); one reporter found sshfs mounts work — single-source, unverified, requires a colima restart).
- **The extension dials unix paths only**: `net.createConnection(\\.\pipe\… on win32, else raw path)` — a plain string is an IPC path in Node; TCP needs `port`/`host` options it never sets ([Node net docs](https://nodejs.org/api/net.html)). So either relay, or fork.
- **Relay variant (unmodified extension):** host `socat TCP-LISTEN:<port>,bind=<vmnet-gateway-addr>,reuseaddr,fork UNIX-CONNECT:"$HERDR_SOCKET_PATH"`; container `socat UNIX-LISTEN:/tmp/herdr.sock,fork TCP:<host-gateway>:<port>`; `HERDR_SOCKET_PATH=/tmp/herdr.sock` in-container. Needs socat in the image and the container→host gateway address (Lima default `192.168.5.2` — unverified for this machine; colima's own FAQ examples use `host.docker.internal`).
- **Narrow-broker variant (recommended if this wiring is built):** the repo **owns** the in-container extension copy (synced every TUI start, no rebuild). Fork that copy minimally to dial a TCP endpoint instead of a unix path, and terminate it on a small host-side broker that accepts only `pane.report_agent`/`pane.release_agent` requests for the expected pane+source and re-issues them via `herdr pane report-agent`. The container then holds no socket capable of driving arbitrary Herdr API calls — the raw herdr.sock has **no documented authentication** ([socket-api.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/socket-api.mdx)), which is why a plain socat passthrough is a real (if local-only) security tradeoff. State authority and `agent_session` metadata work; native conversation restore still does not (below).

**Resume/restore correctness (both relay variants):** after a Herdr server restart, Herdr runs the reported resume command **on the host**. The stock extension reports in-container paths/argv (`pi --resume /home/agent/...`), which would relaunch pi *outside* the container or fail with `resume_not_accepted`-family errors ([socket-api.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/socket-api.mdx), [session-state.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/session-state.mdx)). Either craft the resume argv as a host-executable command (`docker exec … pi --resume …` — first word `docker` is a plain PATH command, admissible per the resume-argv rules; only possible in the forked-extension/broker variant) or set `[session] resume_agents_on_restore = false`. Note the docs conflict on resume support level: CHANGELOG says resume reporting shipped in 0.9.2 (#4687) while the current add-herdr-support page says "Resume commands need Herdr 0.10.0 or later" — on 0.9.3, treat restore as best-effort either way.

### 4.3 The `HERDR_AGENT` hint — not usable on this build; keep on the re-test list

Zero-effort if it worked: `HERDR_AGENT=pi docker exec -it <c> pi`. §3 shows it does not classify on 0.9.3 in any tested configuration. The shipped mechanism per docs is a *host-side env prefix on the wrapper command* — never `docker exec -e HERDR_AGENT=…` (that form appears only in an unmerged proposal in [#2473](https://github.com/herdrdev/herdr/discussions/2473)), and never exported from a shell rc (every pane process would look like pi).

### 4.4 Rejected — herdr machine/SSH mode or a herdr server inside the container

Documented but structurally wrong: "IDs and agent names are scoped to one server" ([agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx)) — a host CLI can never `agent prompt` agents on a container-side server. Also needs sshd in the image and machine churn per ephemeral container. Running pi on the macOS host to dodge the boundary violates the repo's key posture (ADR-0002: the GreenPT key lives only in `.sandcastle/.env`).

### 4.5 Ranking (by fidelity, per advisor)

1. **Wiring 2, narrow-broker variant** — faithful `idle/working/blocked`, official state channel, contained security surface; most moving parts (extension fork + broker + env plumbing). Build this if exact lifecycle states matter.
2. **Wiring 1, host-side bridge** — `working`/`idle` only, no `blocked`; verified primitives; smallest diff; preserves posture. Right default for "show up in the agents list and be promptable".
3. **Hint (§4.3)** — dead on this build; re-test after herdr upgrades; if revived, it is the zero-effort baseline.
4. **SSH machine / container-side server** — rejected (§4.4).

---

## 5. TTY fidelity through `docker exec -it` (Question D)

The byte path — Herdr pane PTY → pane shell → `docker` client → dockerd (Colima VM) → container PTY → pi — is byte-transparent for the sequences that matter:

- **Bracketed paste.** Herdr's `agent prompt` "submits text plus encoded Enter and honors the terminal's live bracketed-paste mode" ([agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx)) — it tracks the pane's observed DECSET 2004 toggles, here pi's own `?2004h`/`?2004l` relayed verbatim by docker's PTY. (*Reasoned from the two verified halves, not live-tested.*)
- **Extended keys / CSI-u.** pi needs extended-key protocols for `Shift+Enter`/`Alt+Enter` ([pi tmux.md](https://unpkg.com/@earendil-works/pi-coding-agent/docs/tmux.md)); Herdr implements kitty-keyboard-mode encoding for pane apps (CHANGELOG), and docker's exec PTY relays bytes unmodified. The tmux-specific settings are irrelevant (no tmux in the chain); pi's in-container `/hotkeys` is the arbiter. (*Reasoned; verify with §6.*)
- **SIGWINCH/resize.** The docker CLI installs a SIGWINCH handler → `ExecResize` with retries and an initial sync ([docker/cli `tty.go`](https://github.com/docker/cli/blob/master/cli/command/container/tty.go); introduced in [moby PR #25273](https://github.com/moby/moby/pull/25273)). (*Components verified in source; end-to-end not live-tested.*)
- **TERM/env.** `docker exec` inherits container-creation env; pass `-e TERM="$TERM" -e COLORTERM="$COLORTERM"` for manual execs — already handled by `tui.mts` for this repo.
- **No `-t` = broken TUI.** Sandcastle's wrapper adds `-it` when host stdin is a TTY — inside a Herdr pane it always is.

---

## 6. Verification recipes (Question E)

All preconditions read-only: `herdr status` (client **and** server version — §3 depends on 0.9.3), `colima status` (`mountType: virtiofs` predicts the §4.2 socket bind-mount failure), `docker ps --filter name=sandcastle`, `herdr agent list`.

1. **Wiring 1 PoC:** add the §4.1 loop to `tui.mts` (or run it as a background script alongside `.sandcastle/pi-tui.sh`), start the TUI in a Herdr pane, then: `herdr agent list` → pane appears as `pi`; `herdr agent rename <pane-id> tui-pi`; `herdr agent prompt tui-pi "Say hi" --wait --timeout 60000` → settles `idle`/`done` without `agent_prompt_stalled`; watch state flips during a real turn; check `Shift+Enter`/resize in the pane (pi `/hotkeys` as arbiter).
2. **Wiring 2 PoC (relay):** start the host socat bound to the vmnet gateway address; from the container: `ip route` (default gateway) and `nc -zv -w2 <gateway> <port>`; then exec pi with the three env vars and confirm `herdr agent list` shows `agent_session.source = "herdr:pi"` and `screen_detection_skipped`-style authority flip (fields observed on this machine for host pi).
3. **Negative controls:** run the TUI with no bridge/env → pane stays unclassified (`agent_not_found` from `herdr agent explain <pane-id>`); report with a non-increasing `--seq` → stale reports ignored.
4. **Hint re-test after upgrades:** re-run §3 tests B/C/E verbatim on the new binary; if B classifies, the hint becomes Wiring 0.

---

## 7. Failure modes and counterexamples

| Symptom | Cause | Reference |
|---|---|---|
| Pane absent from `agent list`; `agent explain` → `agent_not_found` | Container PID namespace hides pi; screen rules never classify (§3 A) | [#2473](https://github.com/herdrdev/herdr/discussions/2473); §3 |
| `HERDR_AGENT=pi` prefix has no effect | Hint not effective on this build (§3 B/C/E); or set inside the container (`docker exec -e`) which the docs explicitly exclude | [agents.mdx v0.9.3](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agents.mdx); §3 |
| *Every* pane looks like pi | Hint exported from a shell rc instead of prefixed on the wrapper | [agents.mdx v0.9.3](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agents.mdx) |
| Classified but `--wait` returns `agent_prompt_stalled` | State didn't flip to `working`/`blocked` within ~5 s of submission (bridge cadence too slow / manifest mismatch) | [agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx) |
| Stale state overwrites newer | `--seq` not monotonically increasing per source | [add-herdr-support.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/add-herdr-support.mdx) |
| Agent lingers after TUI exit | No release call — wait for the idle-shell safety net, or send `pane release-agent` | [add-herdr-support.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/add-herdr-support.mdx) |
| `docker run -v $HERDR_SOCKET_PATH:…` → `operation not supported` | macOS unix sockets don't traverse virtiofs | [colima#997](https://github.com/abiosoft/colima/issues/997), [#712](https://github.com/abiosoft/colima/issues/712), [#1337](https://github.com/abiosoft/colima/discussions/1337) |
| `HERDR_SOCKET_PATH=tcp-host:port` → extension silently dead | Extension dials unix paths only (win32 pipe exception) | extension source; [Node net docs](https://nodejs.org/api/net.html) |
| After server restart, resume relaunches pi on the host (wrong tree) or falls back to a shell | Resume argv runs **on the host**; stock extension reports in-container paths — craft a `docker exec …` argv or set `resume_agents_on_restore = false` | [socket-api.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/socket-api.mdx); [session-state.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/session-state.mdx) |
| Container can drive the whole Herdr session | Plain socat passthrough exposes the unauthenticated herdr.sock — use the narrow-broker variant, bind to the vmnet address only | [socket-api.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/socket-api.mdx) |
| Degraded rendering in container | exec inherited env without `TERM`/`COLORTERM` | [docker exec reference](https://docs.docker.com/reference/cli/docker/container/exec/); fixed by `tui.mts` |
| Timeout/stall ≠ input not sent | "A timeout or `agent_prompt_stalled` does not prove that no input was sent" — read the agent before re-prompting | [agent-automation.mdx](https://raw.githubusercontent.com/herdrdev/herdr/v0.9.3/docs/next/website/src/content/docs/agent-automation.mdx) |

---

## Files Changed

- `docs/research/herdr-agent-detection-in-colima.md` — this document (v2; supersedes the v1 draft, whose `/tmp` staging copy was deleted after placement).
- **Repo working tree: unchanged** beyond this file. (v1's note about pre-existing modifications in `git status` still applies — all predate this research.)

## Notes

**Verified (live, this machine, herdr 0.9.3 — §3):** screen rules never classify a wrapped process (A); the `HERDR_AGENT` hint does not classify under a readable wrapper, a spoofed argv[0], or with a manifest-matching screen (B/C/E); `pane report-agent` classifies a pane and drives `agent list` state (D); `pane read --source detection`, `pane report-agent` flags (`--source/--agent/--state/--message/--seq/--agent-session-id/--agent-session-path/-- <resume argv>`), `pane release-agent`, `agent rename`, `agent status` server/client versions, colima VZF/virtiofs, Herdr socket path, pi remote manifest contents and catalog URL.

**Verified (primary sources read in full):** herdr v0.9.3-tagged docs (agents, add-herdr-support, integrations, concepts, socket-api, agent-automation, cli-reference, connecting-machines, how-to-work, session-state); herdr CHANGELOG 0.7.1→0.9.5; Discussion #2473 and issue #1998; the integration extension source (repo copy, in full); sandcastle docker-provider dist; repo files (`tui.mts`, `pi-tui.sh`, Dockerfile, README, specs); pi `tmux.md`/`terminal-setup.md`; docker exec reference + docker/cli `tty.go` + moby PR #25273; colima #997/#712/#1337 + FAQ; Node net docs.

**Unverified / gaps:**
- Wiring 1's composed pipeline and Wiring 2 end-to-end (relay reachability, gateway address, socat-in-image) — §6 is the shortest path to closing these; nothing mutating was executed for this note beyond scratch panes that were created and closed.
- The hint's behavior under wrapper implementations it was designed for (`nono`, `fence` — not installed) and on 0.9.4/0.9.5; the docs/CHANGELOG-vs-binary discrepancy (§1.3) is documented with repro so a future re-test is one command.
- Whether herdr consumes pi's OSC 7501 (undocumented); resume support level on 0.9.3 (CHANGELOG says 0.9.2, current docs say 0.10.0 — flagged in §4.2).
- The researcher subagent's LLM id (file-guard blocked its env reads); this session's LLM is recorded in the transparency header.
- `herdr --version` output for the researcher's session was guard-blocked; all version claims here come from this session's `herdr status`/`--version` and the server log.
