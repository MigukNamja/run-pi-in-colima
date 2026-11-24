# Host reach from a step container (#1047, spike S5 repeated)

Host run, Darwin arm64, docker client 29.10.0 / server 29.5.2, image `sandcastle:run-pi-in-colima-afk`. Raw log: `tmp/vito-s5-internal.log` (machine-local); probe: `.scratch/s5-internal.mjs`.

The run network is the one `startStepRunner` builds: `startCredProxy({ internalNetwork: true, gateway })` → `rpi-proxy-<id>`, `docker network inspect` `Internal=true`, the `llmproxy` sidecar on `172.22.0.0/16`. Each probe is an HTTP `fetch` and a raw TCP connect from a hardened container (same flags as the step runner). A positive control succeeds on each network, so a refusal is evidence.

| Probe from the container | Default bridge (S5) | Run network |
| --- | --- | --- |
| `host.docker.internal` → host `0.0.0.0` control | 200 | `ENETUNREACH` |
| `host.docker.internal` → host `127.0.0.1`-only listener | **200** (reachable) | `ENETUNREACH` |
| `host.docker.internal` → steward, no token | **401** | `ENETUNREACH` |
| `host.docker.internal` → gateway, no token | **401** | `ENETUNREACH` |
| `llmproxy:4410` gateway, no / wrong / right token | n/a | 401 / 401 / 200 |
| `llmproxy:4410/api/vito/health`, `/api/vito/runs` with the right token | n/a | 403 / 403 |
| `llmproxy:4400`, `llmproxy:<steward port>` | n/a | connection refused (no steward listener) |
| provider port `llmproxy:8081/v1/models` (positive control) | n/a | 400 (listener answers) |
| `1.1.1.1` | n/a | `ENETUNREACH` |

Host side, same run: the steward answers 401 without and with a wrong `x-vito-host-token` and 200 with the right one; the agent gateway answers 401 / 401 / 200 the same way.

## Reading

- On the default bridge a container does reach a host loopback-only listener (Lima user-mode gateway); an unauthenticated call there is refused with 401 by the steward host-token gate and the gateway token. The gate is what protects the steward on that network.
- On the run network no host listener is reachable at all, loopback-only or not: `--internal` plus `gateway_mode_ipv4=isolated` leaves no route to `host.docker.internal`. The only host-bound path is the sidecar's `llmproxy:4410` forward, path-allowlisted to `/v1/(report|dispatch|issues/N|issues/N/labels)` and source-pinned to the run subnet, and it still demands the per-run bearer token.
- The bridge numbers in this table are from a probe whose host listeners ran in a Node process; probing while that process blocked on a synchronous child made every request time out (TCP accepted, no reply). Probe code must keep the listeners' event loop free.
