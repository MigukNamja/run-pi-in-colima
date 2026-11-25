#!/usr/bin/env bash
set -euo pipefail
exec node "$(dirname "$0")/src/cezarimage/cezarimage-cli.mjs" "$@"
