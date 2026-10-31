# sentences.sh — the ONE owner of the 10 refusal sentences shared across both
# launcher templates (#170; census and per-template splits live on the
# ticket; +2 in #242 for the --name contract). Installer-PRIVATE: never shipped to provisioned repos, never in
# the manifest (SHIPMANIFEST_ENTRIES) — the launcher preflight refusals fire
# precisely when a bin/lib module is missing or unsourced, so the sentences
# must be baked into the launcher's own bytes at render time; a runtime-
# sourced shipped module cannot serve those sites (chicken-and-egg). The
# installer runs from its own clone (README install flow), so this module is
# present wherever launchers.sh executes. Precedent: render.sh and
# shipmanifest.sh are installer-private the same way.
#
# Values are byte-identical to the sentences they replaced (pure location
# move — #170 §8: no wording changes). SENT_STALE_TEMPLATE and
# SENT_PIMIRROR_REFRESH carry the literal $DF: single-quoted here because the
# value is template text — runtime interpolation happens in the rendered
# launcher's own double quotes, exactly as before the table. No value
# contains a single quote. Templates reference entries as __SENT_<NAME>__
# (render_template's identifier rule; the surviving-placeholder guard makes
# an unwired placeholder exit 3 — loud, never silent).
#
# Consumers: bin/lib/launchers.sh (expands SENTENCE_ARGS into both
# render_template calls) and the test render snippets (same array). The
# lockstep suite (test/refusaltable.test.mjs) owns table ↔ template
# discipline: no hand-copies, exact census counts, array/assignment lockstep.
# Wording changes go through the golden re-bless ritual (the byte-compares
# feed this table).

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

# The render args, one NAME=VALUE per entry — launchers.sh and the test
# snippets expand "${SENTENCE_ARGS[@]}" verbatim into render_template. Kept
# beside the values so an entry addition is a same-file two-line change; the
# lockstep suite asserts array/assignment lockstep.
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
