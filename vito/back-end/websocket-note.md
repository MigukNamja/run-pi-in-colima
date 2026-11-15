# The run page's live socket — frame vocabulary and what the steward speaks (#522)

**Outcome: emitted.** The cockpit's run page now updates itself through a
`/api/v1/ws` websocket the steward upgrades natively — no translator, no new
dependencies. Polling stays; the socket layers immediacy on top of it.

## The enumeration: what the run page needs

From `vito/front-end/src/api/ws.ts` (the vendored client the page already
shares with `queries.ts`, `tracker-watch.ts` and `host-usage.tsx`), the
`/tasks/:id` route needs exactly two things the 4 s poll cannot give it:

1. **Status currency** — a `queued → running → … → done/failed/cancelled`
   transition should reach the page the moment the steward sees it, not on the
   next tick. The projected record fields that move on a transition:
   `status`, `startedAt`, `closedAt`/`finishedAt`, `error` (= `exitReason`
   when failed).
2. **Stop polling** — once the record is terminal, the poll interval must end.
   `runPollInterval` already does this off the cached status, so any frame that
   lands a terminal status in the cache stops the poll as a side effect.

Every other frame family the existing client speaks (`run-usage`,
`run-step`, `run-output`, `health`, tracker topics) is tolerable to drop —
the run page renders none of them; those pages keep their pollers.

## What was emitted

`vito/back-end/src/cockpit.mjs` + `vito/back-end/src/wsframes.mjs`
(RFC 6455, stdlib only):

| Direction | Frame | When |
| --- | --- | --- |
| → | `{type:"subscribe", topic:"run:<id>"}` | client subscribes; upgrade only accepted at `/api/v1/ws` |
| → | `{type:"unsubscribe", topic:"run:<id>"}` | client leaves; tail stops |
| ← | `{type:"event", topic:"run:<id>", data:{kind:"run-status", id, status, startedAt, closedAt, exitReason, updatedAt}}` | current record on subscribe, then once per record transition; **silence after terminal** |
| ← | `{type:"error", topic:"run:<id>", error}` | unknown run id, or a record read error; no tail is started |
| ← | `{type:"error", topic:"run:<anything-else>", error}` | non-`run:` topics are refused — the steward does not speak `health`, `tracker:*`, … |

Mechanics: one tail per topic polls the run record at the steward's existing
`ssePollMs`, so frames inherit the record's write discipline (`transitionRunRecord`
only writes on real transitions — the frame rate is the transition rate, not
the poll rate). `updatedAt`-only changes emit nothing. The steward pings every
30 s and answers a client `ping` with a `pong`; it keeps no pong bookkeeping
and drops no connection for silence — that half of liveness is the client's
(`src/api/ws.ts`'s 70 s heartbeat watchdog closes and reconnects). A client
frame that is not JSON, or a message type the steward does not know, is
ignored rather than answered; only a malformed frame (bad opcode, over-limit
length, orphan continuation) closes the socket. The upgrade traverses the real
vite proxy (`ws: true`), proven by `vito/front-end/test/proxy.test.ts`.

## The layering on the run page

`TaskWorkspaceRoute` (`vito/front-end/src/routes/task-workspace/task-workspace.tsx`)
holds one `run:<id>` subscription next to its unconditional 4 s poll.
`mergeRunStatus` folds each frame into the cached record between polls and
refuses anything malformed, foreign-id, or a downgrade out of a terminal
status. The socket never gates the query: a refused or dropped socket costs
the immediacy, not the freshness — the poll keeps answering. Removing the poll
in favour of the socket (with replay/resume) is follow-up work, not this
ticket.

## What was left out, deliberately

The client's full vocabulary needs more than the enumerated frames, so the
translator line was not crossed:

- **`lastEventId` / replay** — the client sends it on resume; the steward has
  no event log to replay from (records are single-file state, not an
  append-only stream). A reconnect re-subscribes and takes a snapshot frame
  instead; a transition missed mid-reconnect waits for the poll.
- **Idempotency/dedupe keys, sequence numbers** — none. The record itself is
  the dedupe: a frame carries the full projected status, and a stale frame
  cannot un-finish a terminal run (`mergeRunStatus` refuses it; the steward
  stops its tail at terminal, so the window is one in-flight frame).
- **Snapshot-vs-transition framing** — the first frame after subscribe is a
  full record, indistinguishable on the wire from a transition frame. The page
  folds both identically; a typed snapshot frame is vocabulary the steward
  does not need until a consumer cares.
- **Other topics** (`health`, `tracker:*`, `host-usage`) — still SSE/poll-fed.
  Wiring them would mean tails per store, which is the translator's job, not
  this ticket's.

## Where the evidence lives

- Encoder contract (RFC 6455 lengths, accept key, close): `vito/back-end/test/wsframes.test.mjs` (the codec itself lives in `vito/back-end/src/wsframes-codec.mjs`, `#663`)
- Run-frame vocabulary (topics, run-status projection, event/error frames): `vito/back-end/test/wsframes-runvocab.test.mjs` (`#663`)
- Record-transition → frame behaviour, tails, refusals: `vito/back-end/test/ws-tail.test.mjs`
- Frame fold on the page + poll fallback: `vito/front-end/test/run-live.test.tsx`, `test/task-facts.test.tsx`
- Upgrade through the real vite proxy: `vito/front-end/test/proxy.test.ts`
  (`#522` test), upgrade routing/refusal: `vito/back-end/test/cockpit.test.mjs` (`#516`)
