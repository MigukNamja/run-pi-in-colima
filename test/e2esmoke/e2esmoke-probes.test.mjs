import { test } from "node:test";
import assert from "node:assert/strict";
import { ROOT, smoke, reprovision } from "../../harness/lib/e2esmokepaths.mjs";

test("the #334 step migrates the fixture and runs the proxy-mode preflight against a store in the throwaway WORK — store-only check, never a live daemon", () => {
  const s = smoke();
  assert.match(s, /step "3b\/6 proxy-mode matrix \(#334\/#357\)/, "the sweep has its own named step between the store-absent refusal and the entrypoint probes");
  assert.match(s, /RPI_PROXY_STORE_DIR="\$STORE"/, "the store lives in the smoke's throwaway WORK, never the real \/~/.sandcastle-secrets");
  assert.match(s, /cp "\$ROOT\/bin\/migrate-proxy-stage1\.sh" bin\/migrate-proxy-stage1\.sh \|\| exit 1/, "the fixture is installer-provisioned, not a clone — it lacks the tracked migration tool, so the smoke copies it in from the repo (a real checkout carries it; the copy anchors REPO_ROOT to the fixture, never the host repo)" );
  assert.match(s, /bash bin\/migrate-proxy-stage1\.sh \|\| exit 1/, "the migration is the sanctioned stage-1 path, run from the fixture");
  assert.ok(!/bash "\$ROOT"\/bin\/migrate-proxy-stage1\.sh/.test(s), "the repo copy must never be invoked in place from the fixture cwd — migrate-proxy-stage1.sh anchors REPO_ROOT to its own location and would migrate the host's real .sandcastle");
  assert.match(s, /source bin\/lib\/launcherlib\.sh \|\| exit 1/, "the preflight is the launcher's own — the smoke must not re-implement the gate");
  assert.match(s, /launcher_preflight \|\| exit 1/, "the bare no-argument preflight call (#357: the store providers.json derives the names) — the same call bin/tui.sh makes, now in proxy mode");
  assert.ok(!/node \.sandcastle\/proxylifecycle\.mjs (start|run)/.test(s), "the smoke never starts a live proxy daemon — preflight's check is store-only");
  const migrateAt = s.indexOf("migrate-proxy-stage1.sh");
  const entryAt = s.indexOf('step "4/6');
  assert.ok(migrateAt > -1 && entryAt > migrateAt, "the proxy-mode matrix runs before the entrypoint probes");
});

test("the #334 refusal probe re-adds an EMPTY provider line, requires the refusal to name it, and restores .env byte-identical before the 5/6 snapshot", () => {
  const s = smoke();
  assert.match(s, /printf 'GREENPT_API_KEY=\\n' >> \.sandcastle\/.env/, "the empty declaration — not a valued one — is the #334 ambient vector under test");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/refusal\.err"; then/, "the preflight is invoked inside a ( ) subshell — envcheck's env_die refuses by exit 1, and an exit inside a bare if-condition kills the probe before it can branch (the 2nd smoke run's silent failure)");
  assert.match(s, /grep -q "GREENPT_API_KEY" "\$WORK\/refusal\.err"/, "the refusal names the offending key (count + names, never values)");
  assert.match(s, /grep -q '\^GREENPT_API_KEY=\$' \.sandcastle\/.env \|\| \{ printf 'ERROR: the refusal path edited \.env in place/, "the gate must refuse, never repair — the probe asserts .env untouched between refusal and undo");
  assert.match(s, /grep -v '\^GREENPT_API_KEY=\$' \.sandcastle\/.env > "\$WORK\/\.env\.undo"/, "the undo recomputes .env from its post-append state — a blind cp back from .env.clean would make the byte-compare tautological");
  assert.match(s, /cmp -s \.sandcastle\/.env "\$WORK\/.env\.clean"/, "the restore is byte-compared against the pre-append copy — the migration legitimately rewrote .env, so the pre-migrate snapshot is the wrong residue baseline");
  assert.ok(!/\.env\.premigrate/.test(s), "the pre-migrate .env snapshot is gone — it had zero consumers after the baseline fix and read as load-bearing");
  const refusalAt = s.indexOf("refusal.err");
  const reproAt = s.indexOf("reprovision.sh");
  assert.ok(refusalAt > -1 && reproAt > refusalAt, "the refusal probe restores .env before the re-provision scenario snapshots it");
});

test("the #343 forwards probe poisons forwards.env with a provider key, requires both layers to hold, and restores byte-identical", () => {
  const s = smoke();
  assert.match(s, /printf 'GREENPT_API_KEY=e2e-poison-DO-NOT-SHIP\\n' >> "\$WORK\/store\/forwards\.env"/, "the poison is a VALUED provider line in the forward list — the #343 vector under test");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/fwd-refusal\.err"; then/, "the preflight refusal is invoked in a ( ) subshell, same shape as the #334 probe");
  assert.match(s, /grep -q "GREENPT_API_KEY" "\$WORK\/fwd-refusal\.err"/, "the refusal names the offending key (never the value)");
  assert.match(s, /grep -q 'forwards\.env' "\$WORK\/fwd-refusal\.err"/, "the refusal names the offending file");
  assert.match(s, /FIXTURE_FORWARDS="\$FIXTURE\/.sandcastle\/forwards\.mjs"/, "the choke-point probe imports the provisioned forwards.mjs — the artifact both runners ship, not a re-implementation");
  assert.match(s, /\[\[ "\$FWD_KEYS" == "GH_TOKEN" \]\]/, "the forward map from a poisoned store is exactly the allowlisted GH_TOKEN — the provider key is dropped, not shipped");
  assert.match(s, /cmp -s "\$WORK\/store\/forwards\.env" "\$WORK\/forwards\.clean"/, "the poison is undone byte-identical before the 5/6 re-provision consumes the store");
});

test("the #347 supply probe seeds a name-only line supplied off the forwardable vocabulary, requires the remedy to name FORWARDABLE_NAMES with the positive control, and restores byte-identical", () => {
  const s = smoke();
  assert.match(s, /printf 'ZZPROBE_CANARY=\\n' >> \.sandcastle\/\.env/, "the vector is a NAME-ONLY line in .env — no value ever enters the manifest");
  assert.match(s, /printf 'ZZPROBE_CANARY=e2e-poison-DO-NOT-SHIP\\n' >> "\$WORK\/store\/forwards\.env"/, "the supply is off the forwardable vocabulary — the #347 pass-then-discard vector");
  assert.match(s, /if \( launcher_preflight \) >\/dev\/null 2>"\$WORK\/fwd-vocab-refusal\.err"; then/, "the refusal runs in a ( ) subshell, same shape as the #334/#343 probes");
  assert.match(s, /grep -q "ZZPROBE_CANARY" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal names the offending name (never the value)");
  assert.match(s, /grep -q "FORWARDABLE_NAMES" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal names the deliberate-vocabulary remedy");
  assert.match(s, /grep -q "GH_TOKEN" "\$WORK\/fwd-vocab-refusal\.err"/, "the refusal lists the current vocabulary — the positive control proving GH_TOKEN itself stays forwardable");
  assert.match(s, /cmp -s \.sandcastle\/\.env "\$WORK\/\.env\.clean"/, "the canary is undone byte-identical before the 5/6 re-provision consumes the manifest");
  assert.match(s, /cmp -s "\$WORK\/store\/forwards\.env" "\$WORK\/forwards\.clean"/, "forwards.env restored byte-identical after the probe");
  const probeAt = s.indexOf("ZZPROBE_CANARY=");
  const reproAt = s.indexOf("re-provision scenario");
  assert.ok(probeAt > -1 && reproAt > probeAt, "the #347 probe runs before the 5/6 re-provision — its byte-identical restores are what keep that scenario's snapshot clean");
});

test("the re-provision scenario drops the create-once canary before its launcher preflight — the #347 names-only gate would otherwise refuse the valued canary line", () => {
  const s = reprovision();
  const canaryAt = s.indexOf('printf \'%s=%s\\n\' "$CANARY_KEY" "$CANARY_VALUE" >> "$ENVF"');
  const dropAt = s.indexOf('grep -v "^${CANARY_KEY}=" "$ENVF"');
  const preflightAt = s.indexOf("launcher_preflight || exit 1");
  assert.ok(canaryAt > -1, "the canary injection is expected (write-once proof)");
  assert.ok(dropAt > canaryAt, "the canary drop must come after the injection");
  assert.ok(preflightAt > dropAt, "the launcher preflight runs on the canary-free .env — a valued non-provider line would refuse (#347)");
  assert.match(s, /mv "\$ENVF\.namesonly" "\$ENVF"/, "the drop rewrites .env through a temp file under umask 077 — the 0600 contract survives");
});

test("the #343 forwards probe restores forwards.env before verifying the restore \u2014 the cmp must follow the cp", () => {
  const s = smoke();
  const block = s.slice(s.indexOf('step "    refusal probe:'), s.indexOf('step "    forwards probe:'));
  assert.ok(block.length > 0, "the #343 block is bounded by its refusal-probe and forwards-probe step lines");
  const restore = block.indexOf('cp "$WORK/forwards.clean" "$WORK/store/forwards.env"');
  const verify = block.indexOf('cmp -s "$WORK/store/forwards.env" "$WORK/forwards.clean"');
  assert.ok(restore !== -1 && verify !== -1, "both the restore cp and the verify cmp exist in the #343 block");
  assert.ok(restore < verify, "the restore runs BEFORE the verify cmp \u2014 cmp-before-restore compares the file the probe just poisoned against its own pre-poison snapshot and can never pass (latent since #343; caught by the 2026-11-05 owner e2e run)");
});
