# push skill config — assignments only, no side effects.
# Globs use shell case rules: * matches / too (fail-closed).
PUSH_BRANCH=main
PUSH_REMOTE=origin
PUSH_GATES='bash -n bin/init-repo.sh
bash -n bin/afk.sh
bash -n bin/tui.sh'
PUSH_SUITES='unit|.|npm test'        # node:test suite in test/ (offline, #34)
PUSH_SKIP_PATTERNS='.DS_Store'
PUSH_BLOCKLIST='.sandcastle/.env
.env'
