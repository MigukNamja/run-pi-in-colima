# The chief rpc driver is a transparent JSONL multiplexer, not pi's RpcClient

**Status:** Accepted · 2026-11-02 · issue #294 (chief-bridge spec §A1.8, Amendment A1 §A1.2–A1.4) · amends nothing — this is the implementation decision §A1.5 reserved for the driver build ("the driver decision rides the implementation ticket").

§A1.2 named pi's `RpcClient` as the presumed building block for the in-container rpc driver. Reading the pi 1.4.0 source (`node_modules/@earendil-works/pi-coding-agent`, pinned in `Dockerfile.chief`) falsified the fit on three independent points:

1. **Teardown contract mismatch (§A1.3):** the driver's job on signal is `pi.stdin.end()` — stdin EOF is pi's A1.0 orderly shutdown, which disposes the runtime and exits. `RpcClient.stop()` instead escalates SIGTERM → SIGKILL against the pi process. Building on it would ship a driver whose every `docker stop` hard-kills pi — exactly the disorderly teardown A1.3 exists to prevent.
2. **The multiplexing seam is private:** `send()` and `handleLine()` are not exported surface; there is no public way to place a raw frame on pi's stdin or to observe records as-received for fan-out to N clients.
3. **Typed methods cannot pass frames through:** `RpcClient`'s API is method-shaped (`prompt`, `get_state`, …), but §A1.2 requires the driver to be a transparent pipe — clients speak arbitrary protocol frames (`extension_ui_response` included) correlated by their own ids. A typed facade would either drop unknown frames or re-encode them, breaking as-received forwarding.

## Considered options

- Wrap `RpcClient` and patch around (1)–(3) via internals — couples the driver to pi's private API surface, which can move in any pi version bump; the Dockerfile pins 1.4.0 but the pin moves by design (`chief.sh update`).
- Build the transparent multiplexer directly on `child_process.spawn` + a length-bounded line reader — chosen. ~300 lines, stdlib-only, every §A1.4 invariant owned in one place, and the offline suite drives it end-to-end against a scripted fake pi (no pi binary, no docker needed).

## Consequences

- The driver owns framing, fan-out, backpressure, the dialog policy, and teardown — pi's client library is used by nobody in the container path; pi is a black-box JSONL process to the driver.
- pi version bumps that change rpc framing surface as test failures in `test/chiefdriver.test.mjs` (the fake-pi fixtures encode the §A1.0/A1.2 contract), not as silent breakage behind a library abstraction.
- The `prompt` verb's settle correlation relies on `agent_settled` having no prompt id (§A1.0 frames) — interleaved prompters are out of scope per §A1.6, and the verb documents the single-prompter contract rather than papering over it.
