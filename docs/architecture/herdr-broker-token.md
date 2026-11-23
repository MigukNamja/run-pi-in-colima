# The herdr broker token is a scoped capability, exempt from the credential proxy

`HERDR_BROKER_TOKEN` is in the interactive container's environment on purpose. It is not a leftover secret and not a gap in the credential-proxy work (#953). Decision: #1014.

## Why it is exempt

The credential proxy hides an upstream API key from a client. This token is not an upstream key. It is a capability the launcher issues for one run (`herdrBroker.token`), and the container is meant to hold it so it can call the herdr broker. Putting a proxy in front would hide the one value the client needs to present, so the pattern does not apply.

## What it can do

It authenticates one connection class: the container's dial to the narrow broker, at hello, by constant-time compare. Once authenticated, a client can send only:

- `pane.report_agent` and `pane.release_agent` (`ALLOWED_METHODS` in `herdr/src/herdr-broker/herdr-broker-wire.mjs`). Any other method relays `method_not_allowed`.
- Frames the broker rewrites: it forces pane, source, agent and seq, and strips `agent_session_id`, `agent_session_path` and `resume_argv` (`STRIPPED_KEYS`). A state outside the enum relays `invalid`.

It cannot reach `herdr.sock`, so it cannot `send_text`, `agent.start` or `server.stop`. The socket path never enters the container. It is not valid for any other service.

## Scope

- **Pane:** exactly one, the pane the TUI run was started in. The broker pins the pane id host-side.
- **Network:** the broker binds `127.0.0.1` on an ephemeral port and fails closed if the bind fails. The container reaches it through colima's gateway (`192.168.5.2:<port>`). The token gates the VM subnet, not the container's own processes, and the user controls those anyway (spec §3.3).
- **Bounds:** per-connection frame, concurrent-connection and inbound-byte caps (`DEFAULT_MAX_*`).
- **Audit:** every forward and every rejection is logged to `.sandcastle/logs/herdr-broker.log`. The token is never logged.

## Lifetime

- **Generated:** 32 random bytes (hex) per TUI run, by `generateToken`.
- **Where it lives:** the broker's memory and the launch env (`passthroughEnv`, the `-e` flags on the pi exec). It is never written to disk, the store or an image.
- **Ends:** the broker is in-process in the TUI runner. The watchdog stops it at confirmed container removal (two consecutive `No such object` inspects) or replacement. With no container id path configured the watchdog is off, and teardown or the runner exiting is the bound. Teardown stops it too. A merely stopped container keeps the listener for the restore leg. Every TUI start re-keys, and a herdr restart kills the TUI, so the next run is fresh.

Audit result: it is not long-lived and not broader than the broker needs. No follow-up ticket is raised.

## Sources

`docs/specs/secure-herdr-channel.md` §3.3, §7; `herdr/README.md`; GLOSSARY **channel token**, **herdr broker addressing**.
