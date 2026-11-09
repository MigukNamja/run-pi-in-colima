# vito/prototype — a prototype with a deletion date: it is deleted or promoted when the cezar merge is decided (#494)

One page, served by the steward on its own loopback origin, so a Vito run can
be started, watched and cancelled from a browser without a terminal. It is
**not** the table and it is not a route in the vendored cockpit: it exists to
answer two questions with evidence rather than argument — does the
steward/consigliere seam hold with a browser as its second client, and what
does a run cost to drive end to end?

Nothing here is built: no bundler, no dependency, no Tailwind, no
`front-end/src`, no `@/api/queries`. Plain HTML, ES modules and a stylesheet,
served as static files by `vito/back-end/src/server.mjs`.

## What it talks to

Only `/api/vito/*` on its own origin — the six routes in
[`../back-end/README.md`](../back-end/README.md). It never writes run state:
`record.json` stays orchestrator-authored, and the page's only mutations are
*start* and *cancel*.

## The files

| File | What it is |
| --- | --- |
| `index.html` | form, run list, detail pane — one file, no template engine |
| `app.js` | the DOM half: `fetch`, `EventSource`, rendering. Imports `lib.mjs` |
| `lib.mjs` | the pure half: projection, ordering, event dedupe, status mapping. No DOM, no `fetch`, no `fs` |
| `styles.css` | the whole look — system fonts, phone width first |
| `test/lib.test.mjs` | `node --test` over `lib.mjs`; runs from the repo root with `npm test` |

The split is load-bearing: `lib.mjs` having no DOM or network is what lets
`node --test` exercise the reconnect and projection rules without a browser
shim, and it is where every rule that can be wrong lives. `app.js` holds only
wiring.

## Reconnect rules

- The stream's `id:` is the event log's own `seq`, so a replay and a live tail
  share one clock.
- `mergeEvent(frame, seenSeq)` is the one gate: a frame appends only when its
  seq is strictly higher than the high-water mark. A replayed duplicate or an
  out-of-order frame is dropped, never rendered twice.
- On a browser reconnect, `EventSource` sends the last `id` it saw; a manual
  reopen passes `?lastEventId=<seenSeq>`.
- A `status` frame ends the stream; the page then refreshes the row instead of
  guessing what the terminal state was.
- The event pane sticks to the bottom until the reader scrolls up, then yields.

## Empty and failed states

No fixture data ever appears here. An empty list says "no runs yet"; a steward
that does not answer says so; a `409` on start is rendered as plain language
("a run is already live") and a `409` on cancel as "this run is not owned by
the running steward" — because a record left `running` by a previous steward
is honest but looks stuck.

## How it is launched

`bin/vito.sh` (no arguments) starts the steward and prints the page URL.
`bin/vito.sh --cockpit` starts the fixture stub and vite instead, unchanged.
