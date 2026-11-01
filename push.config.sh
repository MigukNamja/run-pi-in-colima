PUSH_BRANCH=main
PUSH_REMOTE=origin
PUSH_GATES='bash -n bin/init-repo.sh
bash -n bin/afk.sh
bash -n bin/tui.sh'
PUSH_SUITES='unit|.|npm test'
PUSH_SKIP_PATTERNS='.DS_Store'
PUSH_BLOCKLIST='.sandcastle/.env
.env'
