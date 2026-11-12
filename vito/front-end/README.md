# vito/front-end — the table

The cockpit the boss looks at: a React 19 SPA, vendored from the cockpit of
[`open-mercato/cezar`](https://github.com/open-mercato/cezar) at
`49aa091141add2c48f62eb45210b245136fad9da`, and pointed at a Vito server.

It is a **snapshot, not a fork**: upstream owns the cockpit's shape, and this
folder's job is to keep the snapshot honest — every file traceable to the commit
it came from and every deviation declared in one ledger
(`vendor-manifest.json`, per ADR-0037's strangler posture), and a fixture stub
that lets the surface run before a Vito server exists.

## What crosses the seam

**In: the HTTP API under `/api/v1`.** The cockpit is a dumb client of the Vito
server and nothing else — one `fetch` layer (`src/api/client.ts`), one typed
client (`src/api-client/client.ts`), one zod contract (`src/contract/`). Every
call is either project-scoped (`/api/v1/p/:projectId/…`) or workspace-scoped
(`/api/v1/workspace/…`); the scoping rule lives in `src/api-client/utils/project-scope.ts`.
The route inventory the snapshot depends on is `src/contract/`'s exported
schemas; its drift guard is upstream's
[`BACKWARD_COMPATIBILITY.md`](https://github.com/open-mercato/cezar/blob/49aa091141add2c48f62eb45210b245136fad9da/BACKWARD_COMPATIBILITY.md),
which stays upstream by design — a file copied here would drift silently. A Vito
server that stops answering one of those routes breaks a surface here, so that
document is this folder's compatibility contract too.

**In: one WebSocket and one SSE stream.** `/api/v1/ws` carries live run events;
`…/events` carries server-sent events for the settings and workspace views. Both
are read-only from this side.

**Out: nothing.** The cockpit writes only through documented mutations (start a
run, send a message, stop, archive, edit settings); it owns no state of its own
beyond `localStorage` view preferences.

## Interface

**Scripts** (`package.json`) — each answers on exit 0 or fails loudly:

| Command | What it does | Its verdict |
|---|---|---|
| `npm run dev` | vite dev server, `/api` proxied to `VITO_API_PORT` (default 4399) | serving |
| `npm run build` | production bundle into `dist/` | written |
| `npm run typecheck` | `tsc --noEmit` over `src/` + `test/` | zero errors |
| `npm test` | vitest over `test/` only — including `check-vendor`, which re-hashes every vendored file against `vendor-manifest.json` | all pass |
| `npm run check:vendor` | the same integrity check on its own (an optional root argument checks a copy): digests, file set, the hand-edit ledger's structure | zero problems |

**`server/stub.mjs`** — the fixture server. Zero dependencies, index-driven:
`server/fixtures/index.json` is the only routing authority, and an unmatched
request is a 404 **plus** a line in `VITO_STUB_LOG` (default
`server/unmatched.log`), so a surface that silently stopped rendering leaves a
trace.

| Env | Default | Meaning |
|---|---|---|
| `VITO_API_PORT` | `4399` | the port it listens on |
| `VITO_STUB_HOST` | `127.0.0.1` | loopback only, deliberately |
| `VITO_STUB_STATIC` | unset | a directory (`dist/`) to serve as the SPA, with `index.html` fallback |
| `VITO_STUB_LOG` | `server/unmatched.log` | where unmatched requests and served-GET fallbacks are appended |

Its special routes, in the order they are consulted before the fixture index:
`/api/v1/ws` (WebSocket handshake), `…/events` (SSE stream that stays open),
`/api/v1/runs/:id/images/:name` (a generated placeholder PNG — capture cannot
carry image bytes truthfully), `/api/v1/star-count` (always "unavailable",
which is the honest answer for a vendored build), and telemetry `POST`s (204).

**`scripts/ui-smoke.mjs`** — drives a headless browser over the built bundle
against the stub and fails on a console error, an empty `#root`, or a 404 for a
route the fixture index does not know. `SMOKE_BASE` and `SMOKE_PROJECT` point it
elsewhere. It needs `playwright`, which is **not** a dependency of this package:
the smoke is an owner-run check, never a CI requirement.

**`scripts/capture-corpus.mjs`** — re-derives `server/fixtures/` from a live
cezar server (`CAPTURE_BASE`, `CAPTURE_OUT`). It is how the captured fixtures
were produced, kept so the next snapshot can be re-derived instead of
hand-edited.

## Invariants

1. **Every vendored file traces to one commit, and something checks it.**
   `vendor-manifest.json` carries, per file, the upstream git blob sha *and* the
   sha256 of the bytes committed here, and it is the **single ledger of hand
   edits** (ADR-0037): a deviation declares itself on the file's entry —
   `handEdit` with its reason — and is listed in `transformPolicy.handEdits`
   with `handEditCount` matching. `scripts/check-vendor.mjs` — run by `npm test`
   and available as `npm run check:vendor` — recomputes every digest and
   enforces the ledger's structure: a vendored file the manifest does not know,
   a manifest entry whose file is gone, a blank reason, a hand edit the list
   does not name, a listed path no entry declares, and a count that disagrees
   with the entries all fail. One deviation, one manifest entry — no second
   list to edit. The upstream side needs a clone; that is the importer recipe,
   not this check.
2. **Upstream's tests are reference, not coverage.** All 370 vendored
   `*.test.ts(x)` files are kept unchanged so a future update can diff against
   them, and none of them runs here: they exercise cezar's own server, and 20
   import `../../../cezar/src/…` internals that this snapshot does not vendor.
   `tsconfig.json` excludes them from the typecheck and `vitest.config.ts`'s
   `include` never matches them. The coverage that *does* run is `test/`.
3. **Fixtures are shape-true or they are labelled.** Everything in
   `server/fixtures/` is either a body captured from a pinned dry-run server
   (`kind: captured`, with its endpoint and status in `index.json`) or a
   deliberate fabrication (`kind: error`, with its reason). No fixture is a
   guess about a successful response.
4. **The stub never escapes its loopback.** It binds `127.0.0.1`, resolves
   fixture paths against a fixed root with a traversal guard, and refuses
   anything outside `server/fixtures/`.
5. **No capture reaches this folder unsanitized.** Captured bodies are rewritten
   through a fixed host-path map before they are committed; the fixture test
   fails if any `/home/<user>/` path survives.

## Error modes

| Symptom | Meaning | What to do |
|---|---|---|
| `npm run build` fails on a missing module | an `@open-mercato/*` import escaped the aliases | add the alias in `vite.config.ts`, `tsconfig.json` and `vitest.config.ts` — all three, or the build and the typecheck disagree |
| the UI renders an empty pane, `server/unmatched.log` gains a line | the surface wanted a route the fixture index lacks | capture it (`scripts/capture-corpus.mjs`) or add an explicitly-labelled `kind: error` entry |
| `ui-smoke` reports a console error with no api miss | a genuine render error, not a fixture gap | fix it; a tolerated upstream 404 is listed in the script by path with its reason |
| `npm run typecheck` fails inside a vendored `*.test.ts` | the tsconfig `exclude` was narrowed | restore it — those tests cannot compile without the cezar server package |
| the fixture test fails on `/home/` | a capture was promoted without passing through the sanitiser | re-run the sanitiser; never hand-edit a captured body |

## Index

- [`NOTICE`](NOTICE) — provenance and the four documented modifications; the licence of every shipped asset.
- [`vendor-manifest.json`](vendor-manifest.json) — the per-file provenance and digests.
- [`../../docs/adr/0037-vito-front-end-is-a-vendored-cezar-cockpit.md`](../../docs/adr/0037-vito-front-end-is-a-vendored-cezar-cockpit.md) — why the snapshot is vendored, the strangler posture and the single-ledger rule, what "reference-only tests" means, and how an update is done.
- [`src/contract/`](src/contract) — the zod route contract; the closest thing this folder has to a server-side interface.
- [`src/api-client/`](src/api-client) — the typed client and its URL scoping.
- [`server/`](server) — the fixture stub; [`server/fixtures/index.json`](server/fixtures/index.json) is the route table of record.
- [`test/`](test) — the coverage that runs: the stub's routing, path safety and method fallback, the client's `unwrap`/error seam, and `domain-build.test.ts`, the pin that keeps `npm run build` in the domain suite and a broken alias red. The census in [`../../test/libcoveragemap.test.mjs`](../../test/libcoveragemap.test.mjs) holds the file set — a seam test's disappearance is a red run.
- [`scripts/`](scripts) — the vendor integrity check, the corpus capture, and the owner-run UI smoke.
- [`../../vito/STORY.md`](../../vito/STORY.md) — where this folder sits in Vito and what it is for.
