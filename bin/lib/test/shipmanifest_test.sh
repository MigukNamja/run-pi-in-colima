#!/usr/bin/env bash
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_DIR="$(cd "$here/../.." && pwd)"
info() { echo "$*"; }
source "$here/../slice/shipmanifest.sh"
cd "$1" || exit 2
eval "$2"
