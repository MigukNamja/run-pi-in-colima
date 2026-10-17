# Environment: container

- You are running inside an ephemeral Docker container, not on the host machine.
- The repo is mounted at `/home/agent/workspace`; only this mounted workspace persists.
- The host filesystem is not accessible. Changes you make outside the workspace (including to your home directory) are lost when the container stops.
- Assume only the tools baked into the image are available; if something is missing, work around it or report it rather than trying to install on a host.

# Model switching

- Never switch models on your own. If you (or a subagent) want to switch models, first ask the user for permission and wait for their explicit approval.
- Model-switch permission is temporary: it applies only to that specific switch and lapses afterward. It is not a standing authorization — every future model switch requires a fresh, explicit approval from the user.
