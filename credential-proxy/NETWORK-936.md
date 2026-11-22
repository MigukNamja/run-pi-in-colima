# #936 findings: how the AFK sandbox network is built today

Explore step only; no behaviour changed.

## Today

- `proxylifecycle-lifecycle.mjs` runs `docker network create` with two labels and no `--internal`. That makes a plain bridge with default NAT egress.
- The sidecar (haproxy) is created on that network with alias `llmproxy`. It also gets `--add-host host.docker.internal:host-gateway`, so local upstreams are reached from the sidecar and never from the sandbox.
- `main.mts` passes `network: PROXY.network` to `humanOnlySandbox`. The sandcastle docker provider turns `network` (string or array) into `--network` flags, so the sandbox joins the same bridge.
- Sandbox env carries no real provider key: `models.json` baseUrls point at `http://llmproxy:<port>/v1`. `GH_TOKEN` is deleted from the launcher env and used host-side (`makeGh`). #937 is closed, so the sandbox holds no GitHub credential.

## Answers to the open questions

- Can the lifecycle accept an internal network? Yes for the sandbox side. The sandcastle `network` option already takes a name or an array, so the change is launcher-side only: `network create --internal`.
- Sidecar needs two networks: the internal one (alias `llmproxy`, sandbox peer) and the default bridge (upstream egress and `host-gateway`). `docker create` takes one `--network`, so add `docker network connect bridge <sidecar>` before `start`. The sandbox stays on the internal network only.
- GitHub: nothing in the sandbox dials it after #937, so the allowlist need not name github.com. To confirm in the prototype by probing.
- npm/pip/apt during a session: #942-#946 removed downloads from the unattended path. To confirm in the prototype.

## Allowlist shape (proposed)

Entries: `llmproxy` (sidecar, via the internal network) and loopback. Tailscale and herdr are not in the AFK image today. Format as `.github/scripts/runpath-egress-allowlist.json`, with a pin failing when the list grows without a reason.

## Next

1. Prototype in `.scratch/`: internal network plus dual-homed sidecar, one real ticket, record what breaks.
2. Implement allowlist data + pin, session-start probe lines in `afk.log`, update `docs/architecture/gates.md`.

## Caveat

`--internal` removes the default route, so the in-sandbox probe is evidence of the network shape and not a firewall. DNS for external names also fails on an internal network, and the probe must treat that as "blocked".
