
SENT_REINIT_SHIPS_LIBS='re-run bin/init-repo.sh (the installer ships it next to the launchers).'
SENT_RUN_TO_PROVISION='run bin/init-repo.sh to provision.'
SENT_RUN_TO_PROVISION_MODELS='run bin/init-repo.sh to provision (it copies your host ~/.pi/agent/models.json into the repo).'
SENT_REINIT_TAG_BUILDER='re-run bin/init-repo.sh (the launcher builds exactly the tag the runner uses).'
SENT_DOCKER_CLI='docker CLI not found — is colima installed? (brew install colima docker && colima start)'
SENT_DOCKER_DAEMON='docker daemon unreachable — is colima running? (colima start)'
SENT_STALE_TEMPLATE='$DF was rendered from an older template — run bin/init-repo.sh to re-render, then relaunch.'
SENT_PIMIRROR_REFRESH='pimirror_refresh failed on $DF (unexpected Dockerfile shape?) — run bin/init-repo.sh to re-render.'
SENT_NAME_VALUE='--name requires a value — pass the label as the next argument (e.g. --name work) or use --name=<label>.'
SENT_NAME_EMPTY='pass 1-4 letters/digits (separators map to hyphens), e.g. work or orch.'

SENTENCE_ARGS=(
  "SENT_REINIT_SHIPS_LIBS=$SENT_REINIT_SHIPS_LIBS"
  "SENT_RUN_TO_PROVISION=$SENT_RUN_TO_PROVISION"
  "SENT_RUN_TO_PROVISION_MODELS=$SENT_RUN_TO_PROVISION_MODELS"
  "SENT_REINIT_TAG_BUILDER=$SENT_REINIT_TAG_BUILDER"
  "SENT_DOCKER_CLI=$SENT_DOCKER_CLI"
  "SENT_DOCKER_DAEMON=$SENT_DOCKER_DAEMON"
  "SENT_STALE_TEMPLATE=$SENT_STALE_TEMPLATE"
  "SENT_PIMIRROR_REFRESH=$SENT_PIMIRROR_REFRESH"
  "SENT_NAME_VALUE=$SENT_NAME_VALUE"
  "SENT_NAME_EMPTY=$SENT_NAME_EMPTY"
)
