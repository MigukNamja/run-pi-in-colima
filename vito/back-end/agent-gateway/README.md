# vito/back-end/agent-gateway

The agent gateway: a second, narrow loopback listener a sandboxed Vito step agent dials. The GitHub token and the main Cezar API stay on the host; the container holds only a per-run token for this listener. Design: #1042, after the herdr broker pattern (`docs/architecture/herdr-broker-token.md`).

## What crosses the seam

- In: HTTP requests from one run's container, each with `Authorization: Bearer <run token>`.
- In: host-supplied `handlers` (`report`, `dispatch`, `readIssue`, `labels`); the gateway holds no GitHub credential itself.
- Out: the handler's JSON result, or a refusal.
- Out: one `audit` record per request (result, status, run id, method, path). The token is never in it.

## Interface

`startGateway({ handlers, audit?, labels?, maxBodyBytes?, maxConnections? })` resolves to `{ port, issue, revoke, stop }`, or `undefined` when the bind fails (fail closed). It binds `127.0.0.1` on an ephemeral port.

- `issue({ runId, issue })` returns a fresh 32-byte hex token bound to that run and its one ticket.
- `revoke(runId)` ends the token; `stop()` closes the listener.

| Route | Method | Behaviour |
| --- | --- | --- |
| `/v1/report` | POST | `handlers.report`, 202 |
| `/v1/dispatch` | POST | `handlers.dispatch`, 202 |
| `/v1/issues/:n` | GET | `handlers.readIssue`; only the run's own ticket, else 403 |
| `/v1/issues/:n/labels` | PUT | body `{add?, remove?}`; every label must be in the allowlist (`DEFAULT_LABELS`) or the whole change is refused 403 |

## Invariants

- Any other path is 404 and any other method on a known path is 405; neither reaches a handler.
- A missing, malformed, unknown or revoked token is 401, compared in constant time.
- Bodies over `maxBodyBytes` are 413, invalid JSON 400; a throwing handler is 502 with no message leaked.
- This listener does not make the main Cezar API safe: a container reaches any host loopback listener, so the main API needs its own host-only token (open question on #1042).
