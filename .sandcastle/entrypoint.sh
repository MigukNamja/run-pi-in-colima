#!/bin/sh
# sandcastle-entrypoint.sh — copy provisioned config into pi's user-scope dir
# at container start (ADR-0007). models.json + advisor.json are bind-mounted
# read-only at /home/agent/.sandcastle-config/ by the runner and copied into
# /home/agent/.pi/agent/ here — nothing config-ish is baked into the image,
# so provider/advisor edits take effect on the next launch with no rebuild.
#
# models.json lands read-only (444): nothing inside the sandbox may rewrite
# the provider set (pi core never writes it — only auth.json). advisor.json
# stays writable: pi-advisor-flow's /advisor-settings saves work, but the
# change is ephemeral — it dies with the container, and the host/repo copies
# are only ever written on the host (provision re-copies from
# ~/.pi/agent/advisor.json).
#
# Missing sources are tolerated: no models.json mount → pi starts with no
# provider config (both launchers pre-check the staged file and explain the
# fix); no advisor.json → pi-advisor-flow uses its built-in defaults.
# The exec must always happen: sandcastle runs the container with no command
# override, so "$@" is the image CMD (sleep infinity).
set -eu

mkdir -p /home/agent/.pi/agent
if [ -f /home/agent/.sandcastle-config/models.json ]; then
  cp -f /home/agent/.sandcastle-config/models.json /home/agent/.pi/agent/models.json
  chmod 444 /home/agent/.pi/agent/models.json
fi
if [ -f /home/agent/.sandcastle-config/advisor.json ]; then
  cp -f /home/agent/.sandcastle-config/advisor.json /home/agent/.pi/agent/advisor.json
fi

exec "$@"
