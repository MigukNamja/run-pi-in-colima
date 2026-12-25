REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

launcher_session_missing() { printf '%s\n' "${R:-}ERROR:${O:-} $1 missing — ${SENT_REINIT_SHIPS_LIBS:-re-run bin/init-repo.sh (the installer ships it next to the launchers).}" >&2; exit 1; }
