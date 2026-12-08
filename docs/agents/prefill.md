# Measuring what a session's prompt costs

The protocol behind every prompt-cost number on the #549 epic: what the prompt
prefix is made of, how to measure it, what to record beside a number, and what
the number does and does not mean. Self-contained — every number below was
produced by the commands in this file against a real transcript.

## The prefix, and what it is made of

The prompt prefix is everything pi sends before the conversation: the **system
message** (built from named sections) plus the **tool schemas** in the
request's `tools` array. It rides on every request of a session — from cache
after the first — and is rebuilt the same way for every fresh session. The
sections come from `buildSystemPromptSections()` in the pi harness
(`dist/core/system-prompt.js` of the install `pi --version` reports).

| Piece | Content | Source | Baseline chars |
|---|---|---|---|
| `preamble` | the harness identity sentence | pi harness | 126 |
| `tools` | one snippet line per active tool | pi harness; installed packages append theirs | 274 |
| `rules` | per-tool guidelines + concision and path rules | pi harness (extensions may add guidelines) | 589 |
| `docs` | pi documentation pointer block | pi harness | 1,230 |
| `project_context` | the repo's `AGENTS.md`, wrapped in `<project_context>` / `<project_instructions path="…">` framing (170 chars of framing at this cwd) | **this repo** — `AGENTS.md` (9,107 chars) | 9,277 |
| `cwd` | the working directory | pi harness | 34 |
| `skills` | per installed skill: name, description, location, as `<available_skills>` XML built from each `SKILL.md`'s frontmatter | **human's host config** — `~/.agents/skills/*/SKILL.md` (pi also reads `~/.pi/agent/skills/` and `<repo>/.pi/skills/`) | 0 in this sandbox |
| `addendum` | the file's contents, verbatim | **human's host config** — `~/.pi/agent/APPEND_SYSTEM.md` | 0 in this sandbox |
| tool schemas (not a section) | one JSON schema per tool, in the request's `tools` array | pi harness for the built-ins (`read` `bash` `edit` `write`); installed packages add theirs | 4,461 |

The system message is its sections joined by blank lines — 11,540 chars at the
baseline. The standing prefix is the system message plus the tool schemas:
**16,001 chars ≈ 3,596 tokens**.

## How to measure

The cold-prefix number is `usage.input` on the **first assistant message** of
a session transcript, because the first request has an empty cache
(`cacheRead= 0` on it proves the transcript's first request was cold).

**Step 1 — pick the newest transcript** into `T`, running the one line that
matches the environment, in the same shell the next steps run in:

```bash
# host checkout — interactive and Vito-spawned sessions land here
# (PI_CODING_AGENT_SESSION_DIR is mapped onto .sandcastle/pi-sessions):
T=$(ls -t ~/workspace/.sandcastle/pi-sessions/*.jsonl | head -1)
# AFK sandbox worktree — no .sandcastle/pi-sessions; pi's default session dir:
T=$(ls -t ~/.pi/agent/sessions/*/*.jsonl | head -1)
echo "$T"
```

**Step 2 — read the cold prefix off the first assistant message:**

```bash
python3 - "$T" <<'PY'
import json,sys
for line in open(sys.argv[1]):
    o=json.loads(line); m=o.get("message") or {}
    if o.get("type")=="message" and m.get("role")=="assistant":
        u=m.get("usage") or {}
        print("input=",u.get("input"),"cacheRead=",u.get("cacheRead")); break
PY
```

Expected shape: `input= 6347 cacheRead= 0`.

**Step 3 (optional) — where the chars live**, the per-section counts the
composition table records; the first `system` entry of the transcript carries
the full initial sections:

```bash
python3 - "$T" <<'PY'
import json,sys
for line in open(sys.argv[1]):
    o=json.loads(line); m=o.get("message") or {}
    if o.get("type")=="message" and m.get("role")=="system" and m.get("sections"):
        for k,v in m["sections"].items(): print(f"{k:16s} {len(v):6d}")
        print("system total", len("\n\n".join(m["sections"].values()))); break
PY
```

**Step 4 (optional) — tool-schema chars**, from the pi install (`npm root -g`
locates the global modules root the path below assumes):

```bash
node --input-type=module -e "
import * as t from '/usr/local/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/tools/index.js';
let total=0;
for (const d of t.createCodingToolDefinitions({cwd:process.cwd()})) { console.log(d.name, JSON.stringify(d).length); total+=JSON.stringify(d).length; }
console.log('tool schemas total', total);"
```

## What must be recorded with every number

Date; model id and provider; harness version (`pi --version`); cwd; the
extension set — user scope `~/.pi/agent/settings.json`'s `packages` (absent
file = none) plus the repo's `.pi/extensions/`; and the session kind —
interactive or AFK-sandboxed, because an AFK session's first user turn carries
the launcher's ticket context, which inflates `input` without touching the
prefix. **A number without these is an anecdote.**

## What the number means

`input=` on the first assistant message is the **cold-prefix cost per
session**. It is paid:

- on the first request of every session;
- again on every `subagent` spawn (a fresh session, empty cache);
- again after the provider's prompt cache expires (minutes of idle).

Every ordinary later turn re-reads the same bytes from cache — `cacheRead`
carries them and `input` does not. So a trim shows up as a **smaller standing
prefix** (and a smaller `input=` on fresh sessions), never as a smaller number
on a warm turn. Frame savings that way; a per-turn claim needs cache
measurements (`input` + `cacheRead` on later turns) to back it.

Note also what the first-request number is not: it includes the **first user
turn**. At the baseline that turn is the AFK launcher's ticket context — 12,240
chars — about 43% of the measured request and conversation, not prefix.

## Baseline — 2026-11-11

The record card the section above demands, filled in for this checkout:

- **date**: 2026-11-11 (UTC)
- **model**: `glm-5.3-flash` (provider `greenpt`)
- **harness**: pi 1.5.2
- **cwd**: `/home/agent/workspace` — isolated AFK sandbox worktree; aarch64
  Linux, node v22.23.3, bash 5.2.15
- **extension set**: user scope none (`~/.pi/agent/settings.json` absent,
  `packages` empty); project scope `.pi/extensions/gitleaks-gate.ts` (gates
  commit-bound bash calls; adds no section and no tools)
- **skills**: none installed (`~/.agents/skills/` and `~/.pi/agent/skills/`
  absent in the sandbox)
- **addendum**: none (`~/.pi/agent/APPEND_SYSTEM.md` absent)
- **session kind**: AFK-sandboxed
- **transcript**: `~/.pi/agent/sessions/--home-agent-workspace--/` — newest
  `.jsonl` in that directory (this checkout exposes no
  `.sandcastle/pi-sessions/`)
- **measured**: `input= 6347 cacheRead= 0`
- **chars**: system message 11,540 (preamble 126 · tools 274 · rules 589 ·
  docs 1,230 · project_context 9,277 · cwd 34); tool schemas 4,461 (read 1,083
  · bash 1,142 · edit 1,640 · write 596); first user turn 12,240
- **standing prefix**: 16,001 chars ≈ 3,596 tokens ≈ 57% of the measured
  6,347; the rest is the launcher's first user turn
- **divisor**: 28,241 content chars ÷ 6,347 measured tokens = **4.45
  chars/token** for this model and harness build — re-derive it for any other
- **drift from this ticket**: #553's own pointer block adds 215 chars to
  `AGENTS.md` (9,107 → 9,322), so a later measurement of this environment
  reads a `project_context` of 9,492 and a standing prefix of 16,216 chars ≈
  3,644 tokens (+48 on the baseline); the first-request `input=` moves by
  that plus whatever the new session's launcher context weighs
- **drift from #551**: `AGENTS.md` is trimmed 9,322 → 8,059 chars and
  budget-capped (the cap lives in
  `.github/scripts/agents-budget.json`, enforced by `guards/promptbudget.test.mjs`) — a later measurement reads a
  `project_context` of 8,229 and a standing prefix of 14,953 chars ≈ 3,360
  tokens; the first-request `input=` moves down by the trim's 1,263 chars plus
  whatever the new session's launcher context weighs
- **drift from #677**: `AGENTS.md` is trimmed again, **8,194 → 6,773 chars**
  (8,134 → 6,773 code points) — the restatement-and-duplicate pass recorded
  in the 2026-11-15 content-budget note (`docs/research/`, gitignored), §6.3,
  landed whole rather than to the ticket's 500-char floor. A later measurement
  reads a `project_context` of 6,943 and a standing prefix of 13,667 chars ≈
  3,071 tokens (−286 against the #551 row); the first-request `input=` moves
  down by the trim's 1,421 chars plus whatever the new session's launcher
  context weighs

Re-derivation: the headline number from steps 1–2 on any fresh session's
transcript; the section counts from step 3 on the same transcript;
`AGENTS.md`'s char count from the tracked file itself
(`python3 -c "print(len(open('AGENTS.md').read()))"` — 9,107 at the baseline,
9,322 once #553's pointer block is in, 8,059 once #551's trim and budget
land, 6,773 once #677's restatement trim lands).

## The lever table

What could make the standing prefix smaller, what each is worth at the
baseline (token estimates = chars ÷ 4.45), who owns it, and which ticket acts
on it:

| Lever | Measured cost | Owner | Ticket |
|---|---|---|---|
| `project_context` — `AGENTS.md` | 9,277 chars ≈ 2,085 tokens ≈ 58% of the standing prefix | **this repo** — budget-capped by `.github/scripts/agents-budget.json`, enforced by `guards/promptbudget.test.mjs` | #550 landed the first trim (duplicated prose → pointers block); #551 trimmed further and pinned the budget; #677 trimmed the restatements and added the command block (6,773 chars, ≈1,522 tokens well under the cap) |
| `docs` — pi's documentation pointer block | 1,230 chars ≈ 276 tokens | pi harness — out of scope for this repo | — |
| tool schemas — built-in `read`/`bash`/`edit`/`write` | 4,461 chars ≈ 1,003 tokens | pi harness — out of scope for this repo | — |
| tool schema — `codemode`, enabled by `.pi/settings.json` | +1,957 chars ≈ 440 tokens (1,819-char declaration + 138-char guidance line), measured in a fresh session transcript | **this repo** — drop the `+codemode` entry from `.pi/settings.json` to remove | #1340 |
| `rules` — per-tool guidelines | 589 chars ≈ 132 tokens | pi harness (extensions can append) — out of scope for this repo | — |
| `tools` snippets + `preamble` + `cwd` | 434 chars ≈ 98 tokens | pi harness — out of scope for this repo | — |
| `skills` — `SKILL.md` frontmatter | 0 in this sandbox; each installed skill adds name, description and path | **human's host config** (`~/.agents/skills/*/SKILL.md`) — out of scope for this repo | — |
| `addendum` — `APPEND_SYSTEM.md` | 0 in this sandbox | **human's host config** — out of scope for this repo | — |
| `packages` — extra tool schemas | 0 in this sandbox (`packages` empty) | **human's host config** (`~/.pi/agent/settings.json`) — out of scope for this repo | — |

## Known limits

- **Char counts are exact** — python `len()`, not `wc -c`: `AGENTS.md` carries
  UTF-8 (em-dashes), so its 9,173 bytes are 9,107 chars.
- **Token estimates are chars ÷ divisor**, one divisor calibrated to one
  measured total (4.45 at this baseline). A different model, tokenizer or
  harness build moves the estimate without moving a char count.
- **Per-section and per-package token estimates do not add up to the
  concatenated total.** Token boundaries straddle section joins; density
  varies with content; and the request carries framing — message wrappers, the
  `tools` array's per-tool wire format — that belongs to no section. Only the
  measured `input=` on a real transcript is the total; section numbers rank
  levers, they do not sum.
- **The first-request number includes the first user turn.** Interactive and
  AFK sessions differ here by thousands of chars; never compare an AFK number
  to an interactive one without the session-kind field.
- **The baseline is one machine, one model, one date.** A number from another
  environment is a new baseline — recorded with its own card, not compared to
  this one raw.
