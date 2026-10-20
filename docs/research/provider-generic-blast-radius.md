# Blast radius — every greenpt-hardcoded site and its provider-generic replacement

**Status:** Research note resolving wayfinder ticket [#75](https://github.com/MigukNamja/run-pi-in-colima/issues/75) (map [#73](https://github.com/MigukNamja/run-pi-in-colima/issues/73)). A `file:line` sweep of the repo at commit `0f15033` (2026-10-19), with the provider-generic replacement for each site and a section for the couplings that are **not** text swaps. No behavior was changed by this note.

**Agent:** pi coding agent, running inside the colima sandbox, as the resolver for research ticket #75.

**LLM:** `greenpt/deepseek-v4.1-flash` (the session model at time of writing).

**Prompt (verbatim, the ticket's question):** "Which sites in this repo assume a single hardcoded `greenpt` provider, and what is each one's provider-generic replacement once `models.json` is a copy of the host's `providers` object?"

**Method:** `grep -rn 'greenpt\|GREENPT'` across the repo (excluding `node_modules`, `.git`, `pi-sessions`, `worktrees`, `logs`), each hit read in context; `test/fixtures/templates/*.golden` compared against their `bin/lib/tpl/*` sources; the modified/untracked state of generated artifacts (`.sandcastle/tui.mts`, `main.mts`, `afk.sh`, `tui.sh`, `Dockerfile`, `models.json`, `advisor.json`, `bin/afk.sh`, `bin/tui.sh`) treated as *outputs* of the templates rather than independent sources.

**Total: 39 files carry the string** (counting `docs/research/**` historical notes, which are records and not action sites). The action sites are below.

---

## 1. The installer (`bin/init-repo.sh`) — 35 hits, the largest single cluster

| Line | What it assumes | Provider-generic replacement |
| --- | --- | --- |
| L61 | Header comment: "validates … `GREENPT_API_KEY` and `GH_TOKEN`" | Name the derived set + `GH_TOKEN` |
| L182 | `--gh-cli\|--greenpt-key\|--use-host-key` — the *removed-flag* refusal list (ADR-0002) | Keep as-is: these are retired flags, not provider wiring |
| L392 | `.env` canonical template line `GREENPT_API_KEY=` | One commented key line per copied provider, generated from the host config |
| L424–L431 | `for REQ_KEY in GREENPT_API_KEY GH_TOKEN; do env_require_key …` | Iterate the derived key set, then `GH_TOKEN` |
| L459–L460 | `jq -e '.providers.greenpt'` precondition + `die "No 'greenpt' provider"` | Require `providers` to be a non-empty object; die naming what is missing |
| L462–L469 | `jq -r '.providers.greenpt.apiKey'` + env-var-reference check | Union over `providers[*].apiKey`; refuse any non-reference (secret-shape policy #40/#62) |
| L474–L476 | `[[ "$KEY_VAR_NAME" == "GREENPT_API_KEY" ]]` — the single-name rule | Retire or narrow (ticket [#77](https://github.com/MigukNamja/run-pi-in-colima/issues/77) decides); the invariant to keep is "every name used downstream is one the gate validated" |
| L477 | `BASE_URL="$(… .providers.greenpt.baseUrl)"` + info line | Report the whole copied set (provider → baseUrl), so widening is visible |
| L496–L504 | `jq '{providers: {greenpt: .providers.greenpt}}'` — **the filter that drops every other provider** | `jq '{providers: .providers}'` (verbatim copy of the host's providers object) |
| L521–L526 | Legacy `greenpt-models.json` migration | Unchanged (historical filename, one-way) |
| L665 | PAT/lockstep list asserting the generated guard lines: `"delete process.env.GREENPT_API_KEY" "delete process.env.GH_TOKEN"` | Must list **N+1** lines in lockstep with `parameterize.awk`'s output |
| L784–L785 | Interactive smoke test: `m.providers.greenpt.baseUrl` | Assert over every copied provider |
| L1021–L1029 | AFK smoke test: same greenpt assertion, second copy | Same generic assertion (or share one helper) |
| L1177 | Security-posture help text: "`GREENPT_API_KEY` + `GH_TOKEN` — 0600" | "one key per provider + `GH_TOKEN`" |

## 2. Shipped modules and templates

| Site | What it assumes | Replacement |
| --- | --- | --- |
| `bin/lib/envcheck.sh` (whole module) | Generic already — takes a key **name** as an argument | **No change.** This is the seam that makes the rest cheap; the gate's *rule* stays, only its *call sites* change |
| `bin/lib/secretgate.sh:44` | Comment cites `${GREENPT_API_KEY}` as the reference shape | Comment only |
| `bin/lib/parameterize.awk:24` | Emits exactly `delete process.env.GREENPT_API_KEY;` (one line, `guard_done` latch) | Emit a **list** of `delete process.env.<NAME>;` lines — needs a new installer argument (name list), and the `guard_done` latch becomes a per-name list |
| `bin/lib/tpl/tui.mts.tpl:28` | `MODEL.includes("/") ? MODEL : "greenpt/" + MODEL` | The validated-prefix resolver (ticket [#78](https://github.com/MigukNamja/run-pi-in-colima/issues/78)) — this heuristic is **wrong** for TensorX's slash-bearing ids |
| `bin/lib/tpl/tui.mts.tpl:111` | `delete process.env.GREENPT_API_KEY;` | One delete per derived key |
| `bin/lib/tpl/tui.sh.tpl:25,61` | Comment + `for k in GREENPT_API_KEY GH_TOKEN` | Iterate the derived set + `GH_TOKEN` |
| `bin/lib/tpl/afk.sh.tpl:8,44` | Comment + same `for k in …` loop | Same |
| `bin/lib/tpl/afk.sh.tpl:72–83` | Baked-models check: reads `…providers.greenpt.apiKey`, asserts the ref is `${GREENPT_API_KEY}` | Union over `providers[*].apiKey`; assert each is a *well-formed* ref, not one fixed name |
| `bin/lib/tpl/Dockerfile.tpl:35` | Comment: "pi interpolates `${GREENPT_API_KEY}` at request time" | Comment only |
| `bin/tui.sh`, `bin/afk.sh` (provisioned copies) | Generated from the templates above | Regenerated by a re-run |

## 3. `.env.example` and its rewrite policy — the sharpest coupling

| Site | What it assumes | Replacement |
| --- | --- | --- |
| `bin/init-repo.sh:392` (template) | Fixed two-key header | Provider lines above the marker; the **`GH_TOKEN=` line must keep its position as the last line of the canonical header** |
| `bin/lib/envexample.sh` | Tail-detection anchors on `GH_TOKEN=`: `if ($0 == "GH_TOKEN=") { gh = 1; tail = "" }` | Depends on where new key lines go. Inserting them **above** `GH_TOKEN=` leaves the anchor semantics intact; inserting them **below** silently reclassifies them as the "pre-marker tail" and can change the returned status token (`canonical`/`normalized`/`preserved`) — see §4 |

## 4. Couplings that are **not** text swaps

1. **`GH_TOKEN=` as the `.env.example` anchor** (`bin/lib/envexample.sh`). The rewrite policy splits the file *only* at the issue-tracker marker, but its **pre-marker** compatibility path (files predating #37) finds the tail by locating the literal `GH_TOKEN=` line. New provider key lines above it are safe; below it, they leak into the tail heuristic. The spec must fix an order (recommend: all provider keys, then `GH_TOKEN=`, then the marker) and pin it with an `envexample` test.
2. **The guard-name list is duplicated three ways**: `parameterize.awk` emits the names, `bin/init-repo.sh:665` greps for the exact expected lines, and `bin/lib/tpl/tui.mts.tpl:111` hardcodes its own. Generalizing to N names means one **source of truth** for the list (the copied provider set) feeding all three, or drift becomes silent.
3. **`tui.mts.tpl`'s `MODEL.includes("/")` heuristic** misbehaves for TensorX's slash-bearing ids (§6 of the provider-entry note): the bare id `deepseek/deepseek-v4.1-flash-1017` contains a slash but is not provider-qualified.
4. **The `--model` validation regex** `^[A-Za-z0-9._:@/-]+$` permits `tensorx/deepseek/deepseek-v4.1-flash-1017`, but it also permits prefixes that are not providers at all — validation must move from *shape* to *shape + known-provider check*.
5. **The AFK agent ref** is emitted as `pi("<model>:<thinking>")` (`parameterize.awk`), i.e. an **unqualified** id today. With two providers this is the default-provider question (ticket #78).
6. **`advisor.json` is copied from the host and never validated** (`bin/init-repo.sh` copy step). The host's `advisorFallbackModel: "tensorx/z-ai/glm-5.3-flash"` is already present and inert; nothing checks that its provider exists in the copied set.
7. **The interactive image build hash includes `models.json`** (`bin/tui.sh`, `H_INPUTS=("$DF" "$MODELS")`), so a provider-set change correctly forces a rebuild — no change needed, but worth an assertion in the spec so it is not "fixed" by accident.
8. **`.sandcastle/advisor.json` is tracked in git** while `.sandcastle/models.json` is generated; a tracked file carrying provider refs (`tensorx/…`) is a second place provider names appear outside `models.json`.

## 5. Offline tests and golden fixtures (the green gate)

| Site | What it assumes | Replacement |
| --- | --- | --- |
| `test/envcheck.test.mjs:15–16, 309, 341` | Documentation + **assertions that the single-name rule exists** (`/\[\[ "\$KEY_VAR_NAME" == "GREENPT_API_KEY" \]\]/`) | These assertions must change *with* the decision in #77 — they are what makes the rule's retirement test-covered |
| `test/envcheck.test.mjs:97–272` | Fixtures keyed on `GREENPT_API_KEY` / `GH_TOKEN` | Add a second-provider fixture; keep existing cases |
| `test/keygate.test.mjs:10–11, 47, 120–251` | Refusal matrix for two keys; launcher `for k in GREENPT_API_KEY GH_TOKEN` assertion; a `MODELS` JSON constant | Extend to a two-provider refusal matrix (missing second key, placeholder second key); the launcher assertion becomes the derived-set check |
| `test/parameterize.test.mjs:64` | Expects exactly one guard line | Expect the emitted list |
| `test/herdrbroker.test.mjs:752` | Asserts `delete process.env.GREENPT_API_KEY;\ndelete process.env.GH_TOKEN;` verbatim in a generated runner | Update to the multi-name form |
| `test/envexample.test.mjs:41,124,165` | Canonical-header fixtures containing `GREENPT_API_KEY=` | Add the provider lines in the fixed order; keep the `GH_TOKEN=` anchor case |
| `test/secretgate.test.mjs:162–167` | Fixtures use `providers.greenpt` | Add a literal key under a second provider (the matcher is already provider-agnostic) |
| `test/fixtures/templates/*.golden` (Dockerfile, afk.sh, tui.mts, tui.sh) | Byte-for-byte golden copies of current templates | Regenerate after the templates change |

`test/piconfig.test.mjs`, `test/dockerignore.test.mjs`, `test/clean.test.mjs`, `test/shippedmanifest.test.mjs` carry only incidental hits (one string each) — check them, but no rule change is expected.

## 6. Documentation and recorded decisions

| Site | What it assumes | Replacement |
| --- | --- | --- |
| `README.md` (12 hits) | "must contain a `providers.greenpt` entry"; "a dedicated low-limit GreenPT key lives in `.sandcastle/.env`" | Prerequisites become provider-set based, **plus** the copy-all warning: every host provider is copied into the sandbox and every one of their keys becomes required in `.env` |
| `docs/adr/0002-env-single-source-no-inheritance.md` (4 hits) | Names the two vars as *the* required set; the amendment text fixes the count at two | Amend or supersede — ticket [#79](https://github.com/MigukNamja/run-pi-in-colima/issues/79) |
| `docs/adr/0004-launchers-live-in-bin.md` (1 hit) | Incidental reference | Check only |
| `GLOSSARY.md` (1 hit) | `models.json` described as greenpt-derived | Add/tighten terms — ticket #79 |
| `docs/specs/install-refactor.md` (10 hits) | §5/§6 state the greenpt-shaped models step and key matrix | Amend in place or mark superseded — ticket #79 |
| `package.json` (1 hit), `prototype/broker-channel/run-kit-part1.sh` (4 hits) | Incidental / historical | Check only |
| `docs/research/**` | Historical records (part A, the EU provider survey, the peer comparison) | **Do not edit** — they are dated evidence |

## 7. What the spec must transcribe

1. The **copy** filter: `providers` copied verbatim; `providers` must be a non-empty object.
2. The **derived key set**: the union of `providers[*].apiKey` env-var references, in provider order, plus the fixed `GH_TOKEN`.
3. The **three-way lockstep** for the no-inheritance guard list (§4.2) and the single source of truth that ends it.
4. The **`.env.example` line order** (§3/§4.1) with the `GH_TOKEN=` anchor preserved last in the header.
5. The **resolver rule** for `provider/id` (§4.3–4.5) — decided in #78, transcribed here.
6. The **test delta**: §5's table, since the repo's offline suite is the acceptance gate.
7. **Comment-only sites** (§1 L61/L182/L1177, §2 secretgate/Dockerfile) — cheap, but they are where a reader learns the rule.

## Sources

**Primary — this repo at `0f15033`:** `bin/init-repo.sh`, `bin/lib/envcheck.sh`, `bin/lib/envexample.sh`, `bin/lib/parameterize.awk`, `bin/lib/secretgate.sh`, `bin/lib/tpl/{afk.sh,tui.sh,tui.mts,Dockerfile}.tpl`, `bin/{afk.sh,tui.sh}`, `test/*.mjs`, `test/fixtures/templates/*.golden`, `README.md`, `GLOSSARY.md`, `docs/adr/0002`, `docs/specs/install-refactor.md` — read directly, `file:line` recorded above.

**Repo-internal cross-references:** `docs/adr/0002` (env single source, no inheritance) · issues [#37](https://github.com/MigukNamja/run-pi-in-colima/issues/37) (`.env.example` rewrite policy), [#39](https://github.com/MigukNamja/run-pi-in-colima/issues/39)/[#62](https://github.com/MigukNamja/run-pi-in-colima/issues/62) (secret-shape policy), [#24](https://github.com/MigukNamja/run-pi-in-colima/issues/24) (single provisioning), [#55](https://github.com/MigukNamja/run-pi-in-colima/issues/55)–[#57](https://github.com/MigukNamja/run-pi-in-colima/issues/57) (key gate), [#70](https://github.com/MigukNamja/run-pi-in-colima/issues/70) (224-test green baseline).
