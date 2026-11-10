# vito/back-end

The Vito steward: a loopback-only HTTP service that starts Vito runs and lets a
browser watch them. It is the only writer of *process* state (which child it
spawned, which child it killed); it never authors run state — `record.json` and
`events.ndjson` stay orchestrator-authored, and the steward only reads and
projects them.

## What crosses the seam

- In: one `task` string per accepted run; HTTP requests from the prototype page
  or a local client.
- Out: JSON projections of orchestrator run records; an SSE stream of an
  orchestrator event log; a spawned `node vito/orchestrator/spawn-one.mjs`
  child per run (one at a time).
- Config: `VITO_STEWARD_PORT` (default 4400), repo root resolved from this
  folder's position, runs dir `vito/orchestrator/.runs`.

## Interface

All API paths are prefixed `/api/vito`.

| Route | Method | Behaviour |
| --- | --- | --- |
| `/api/vito/health` | GET | `{ok, runsDir, steward:{pid, since}, activeRunId}` |
| `/api/vito/runs` | GET | Projected rows for every `.runs` record, newest first (`title` = first task line capped at 80 chars, `controllable` = this steward owns the live child) |
| `/api/vito/runs` | POST | Body `{"task": "...", "model": "...?", "base": "...?", "attachments": ["path", ...]?}` → `202 {id}`; 400 on a wrong-shaped body; 409 if a child is live; 503 when the orchestrator refuses (missing `node`, missing `.sandcastle/models.json`, spawn failure) |
| `/api/vito/runs/:id` | GET | Row plus `container`, `proxy`, `sessionId`, `eventCount`, `lastSeq`; 404 when the record is absent (falling back to a stashed spawn-failure message when the child died before writing a record) |
| `/api/vito/runs/:id/cancel` | POST | SIGTERM the child's process group, SIGKILL after 10 s → `202`; 409 for a foreign/already-cancelled run; 404 for an unknown id |
| `/api/vito/runs/:id/events` | GET | SSE: replay of the last complete ≤2000 events (`id:` = seq), then tail-poll at 400 ms with `: ping` heartbeats; ends with an `event: status` frame when the record reaches a terminal status; honours `Last-Event-ID` header or `?lastEventId=` |

Static surface (prototype page, served from `vito/prototype`): `GET /` →
`index.html`, `/app.js`, `/lib.mjs`, `/styles.css`; HEAD answers like GET
without a body; any other method under `/` is 405; any other path is 404.

## Invariants

- Binds `127.0.0.1` only. A request whose `Host` is not `127.0.0.1[:port]` /
  `localhost[:port]` gets 403; a `POST` whose `Origin` is present and not one
  of those two forms gets 403. No CORS headers are ever sent.
- Concurrency 1: at most one live spawned child; `POST /runs` while one is
  live is 409.
- Cancel only steward-owned children (the child it spawned and still tracks);
  a run started by the CLI or by a previous steward process is never signalled.
- Corrupt or incomplete run records fail the request loudly (500, path in the
  message); missing records are plain 404s.
- Graceful shutdown (SIGTERM/SIGINT) ends SSE streams, terminates the live
  child (TERM, then KILL after 5 s), closes the listener and exits 0 — no
  timer or socket keeps the process alive.

## Error modes

- `403` foreign Host/Origin; `404` unknown run or path; `405` wrong method;
  `409` run already live / cancel not owned / cancel repeated;
  `413` oversized body; `500` corrupt run record or unexpected failure;
  `503` orchestrator unavailable (refusal message passed through verbatim).
- A child that dies before writing a record has its stderr tail (4000 chars)
  stashed and surfaced as the 404 body once; the entry is dropped when its
  record appears.

## Index

- `src/server.mjs` — listener, routing, request guards, SSE wiring, CLI entry.
- `src/supervisor.mjs` — child lifecycle, cancel, failure stash.
- `src/runs.mjs` — reads and projects orchestrator run records.
- `src/events.mjs` — event-log replay/tail helpers, SSE frame encoding.
- `src/static.mjs` — the prototype's four files, confined to `vito/prototype` and traversal-safe.
- `test/` — node:test suites; run from the repo root with `npm test`.
