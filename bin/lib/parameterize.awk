# parameterize.awk — the installer's AFK parameterization pass over main.mts,
# spec §4 items 1–6 (docs/specs/install-refactor.md §4, ADR-0003; item 6 is
# the ADR-0007 config staging added to this pass), extracted verbatim from
# bin/init-repo.sh (issue #34) so tests can exercise it offline:
# test/parameterize.test.mjs. Spec §4 item 7 (the #18 errored-turn exit
# guard) is NOT this program — bin/init-repo.sh appends it separately after
# run(). Invoked by the installer as:
#
#   awk -v model="$MODEL" -v model_ref="$MODEL_REF" -v thinking="$THINKING" \
#     -v image="$IMAGE_AFK" -v keys="$PK_REQUIRED_LIST" \
#     -f "$SCRIPT_DIR/lib/parameterize.awk" .sandcastle/main.mts > .sandcastle/main.mts.new
#
# The guard's delete list (#91) is derived: one line per key the copied
# providers declare (the whitespace-separated names in `keys`), plus
# GH_TOKEN — the AFK slice's own token, always scrubbed. Never a hardcoded
# provider name: copy-all means the provider set is whatever the host has.
# The agent line (#92) bakes the QUALIFIED provider/id reference
# (`model_ref`) resolved and validated at install time — the anchor still
# matches the stock init line, whose bare model travels verbatim from
# --model. Pure text→text transform: all parameters arrive via -v (no shell
# interpolation). On anchor drift (stock template shape changed) it prints
# the missing anchors to stderr and exits 3 — the caller must abort, never
# emit a partial main.mts. Keep in lockstep with the install-time
# verification PAT list in bin/init-repo.sh (grep loop after this pass).
/^import / { seen_import=1; print; next }
!guard_done && seen_import {
  print "import { existsSync } from \"node:fs\";"
  print ""
  print "// Security guard (docs/specs/install-refactor.md §6, ADR-0002): host env"
  print "// values must NEVER reach the container — keys come only from"
  print "// .sandcastle/.env (resolveEnv reads the file first). Deleting these"
  print "// kills the only leak path: an empty .env value falling through to an"
  print "// inherited host variable. One delete per copied provider's key (#91),"
  print "// derived from the same parse the installer gates with — plus GH_TOKEN."
  ng = split(keys, guardkeys, " ")
  for (gi = 1; gi <= ng; gi++) print "delete process.env." guardkeys[gi] ";"
  print "delete process.env.GH_TOKEN;"
  print ""
  print "// Config staging (ADR-0007): the provisioned config is mounted read-only"
  print "// at /home/agent/.sandcastle-config/ and the image's ENTRYPOINT wrapper"
  print "// copies it into /home/agent/.pi/agent/ at container start — nothing"
  print "// config-ish is baked, so provider/advisor edits take effect on the next"
  print "// launch without a rebuild. models.json is required (fail fast with the"
  print "// remedy); advisor.json is optional (pi-advisor-flow defaults without it)."
  print "if (!existsSync(\".sandcastle/models.json\")) {"
  print "  console.error(\"ERROR: .sandcastle/models.json missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).\");"
  print "  process.exit(1);"
  print "}"
  print "const configMounts = ["
  print "  { hostPath: \".sandcastle/models.json\", sandboxPath: \"/home/agent/.sandcastle-config/models.json\", readonly: true },"
  print "  ...(existsSync(\".sandcastle/advisor.json\")"
  print "    ? [{ hostPath: \".sandcastle/advisor.json\", sandboxPath: \"/home/agent/.sandcastle-config/advisor.json\", readonly: true }]"
  print "    : []),"
  print "  // Git credential (ADR-0008): this repo's read-write deploy key + the"
  print "  // generated ssh_config/known_hosts, mounted read-only at /home/agent/.ssh."
  print "  { hostPath: \".sandcastle/ssh\", sandboxPath: \"/home/agent/.ssh\", readonly: true },"
  print "];"
  guard_done=1
}
$0 == "await run({" && !run_done {
  print "const AFK_AGENT = pi(\"" model_ref ":" thinking "\");"
  print ""
  print "const runResult = await run({"
  run_done=1; next
}
$0 ~ ("^  agent: pi\\(\"" model "\"\\),$") {
  print "  agent: AFK_AGENT,"
  print "  maxIterations: 20,"
  print "  branchStrategy: { type: \"merge-to-head\" },"
  agent_done=1; next
}
$0 == "  sandbox: docker()," {
  print "  sandbox: docker({ imageName: \"" image "\", mounts: configMounts }),"
  sandbox_done=1; next
}
{ print }
END {
  missing = ""
  if (!guard_done) missing = missing " env-guard"
  if (!run_done) missing = missing " run-line"
  if (!agent_done) missing = missing " agent-line/maxIterations/branchStrategy"
  if (!sandbox_done) missing = missing " sandbox-imageName"
  if (missing != "") {
    print "parameterization pass incomplete — main.mts shape drifted from the stock template; anchors missing:" missing > "/dev/stderr"
    exit 3
  }
}
