import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, smoke } from "../../harness/lib/e2esmokepaths.mjs";

test("the #334 ambient-net probe runs the REAL baked pi-work with a stubbed pi binary, requires a positive control, and asserts the provider sentinel absent", () => {
  const s = smoke();
  assert.match(s, /mktemp -d "\$\{RPI_E2E_WORK_DIR:-\$HOME\}\/e2e-smoke\.XXXXXX"/, "the smoke's temp tree lives under the user home \u2014 colima bind-mounts only its configured paths (default: the home dir), so a macOS TMPDIR fixture would present an EMPTY workspace to the daemon and the first bind-mounted run would fail with pi-work's no-.env error");
  assert.match(s, /\[\[ -f "\$FIXTURE\/.sandcastle\/.env" \]\] \|\| fail "#334 ambient-net probe: the fixture lost \.sandcastle\/\.env before the probe/, "a host-side pre-check confirms the fixture still has .env before the guard runs \u2014 so a guard failure is unambiguously a daemon-sharing problem, never misreported when the fixture itself regressed");
  assert.match(s, /docker run --rm --entrypoint sh --user "\$UID_GID" -v "\$FIXTURE:\/home\/agent\/workspace" "\$IMG_TUI_334" -c 'test -f \/home\/agent\/workspace\/.sandcastle\/.env'/, "the first bind-mounted run is preceded by a daemon-visibility guard \u2014 an invisible fixture path must fail with the RPI_E2E_WORK_DIR remedy, not pi-work's generic no-.env error");
  assert.match(s, /RPI_E2E_WORK_DIR=\$RPI_E2E_WORK_DIR is not an existing, writable directory/, "a bad RPI_E2E_WORK_DIR override fails fast with the named remedy \u2014 raw mktemp output must not surface as a confusing code bug");
  assert.match(s, /"\$WORK" == \*\/e2e-smoke\.\* \]\]; then/, "the cleanup rm -rf fires only on the smoke's own path shape \u2014 with WORK now under the user home, a future edit that leaves WORK unset or repointed must never turn the trap into a home-directory deletion");
  assert.match(s, /--entrypoint \/usr\/local\/bin\/pi-work/, "the probe exercises the image-baked pi-work, not a re-rendered copy");
  assert.match(s, /-e TMUX=probe/, "TMUX set takes pi-work's exec-pi shortcut — the stubbed binary answers instead of a TUI");
  assert.match(s, /-e PATH=\/tmp\/fakebin:/, "the stub shadows pi via PATH, never by overwriting the baked binary");
  assert.match(s, /-e GREENPT_API_KEY=ambient-sentinel -e AMBIENTPROBE_SENTINEL=here/, "ambient exports seed both the vector and its positive control");
  assert.match(s, /-v "\$FIXTURE:\/home\/agent\/workspace"/, "the fixture mounts as the workspace — the post-migrate proxy-shaped models.json drives the conditional unset");
  assert.match(s, /-v "\$WORK\/probe\.env:\/home\/agent\/workspace\/\.sandcastle\/.env:ro"/, "the probe .env overlays the real one — the refusal-probe-restored file is never mutated");
  assert.match(s, /grep -q '\^AMBIENTPROBE_SENTINEL=here\$' "\$WORK\/ambient\.out"/, "the control must be present first — without it the probe is vacuous");
  assert.match(s, /if grep -q 'ambient-sentinel' "\$WORK\/ambient\.out"; then/, "the provider sentinel's absence is asserted as a negation, after the control passes");
  assert.match(s, /resolveEnv approximation/, "the posture is stated in the run log: the probe hand-builds the runner's -e injection because resolveEnv is unexported");
  const RENDER = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "render.sh");
  const IMAGEBUILD = resolve(import.meta.dirname, "..", "..", "bin", "lib", "image", "imagebuild.sh");
  const HELPER_TPL = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl");
  const SENTENCES = resolve(import.meta.dirname, "..", "..", "bin", "lib", "sentences.sh");
  const dir = mkdtempSync(join(tmpdir(), "ambient-unset-"));
  try {
    const dst = join(dir, "rendered");
    const r = spawnSync("bash", ["-c",
      `source ${JSON.stringify(RENDER)} && source ${JSON.stringify(SENTENCES)} && source ${JSON.stringify(IMAGEBUILD)} && source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} && render_template ${JSON.stringify(dst)} ${JSON.stringify(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.tpl"))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})"  "$@" "\${SENTENCE_ARGS[@]}"  $(seam_dockerfile_render_values)`,
      "render_template",
      'NPM_EXTENSIONS="synthetic-pkg@1.0.0" ',
      "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9",
      "PROVIDER_KEY_NAMES=GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY",
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, `Dockerfile render failed: ${r.stderr}`);
    assert.match(readFileSync(dst, "utf8"), /unset GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/, "the rendered Dockerfile bakes the four-state unset against the ACTUAL key names \u2014 the template's __PROVIDER_KEY_NAMES__ placeholder is substituted at render time, so the baked pi-work drops the ambient export the probe seeds");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the ambient-unset cross-pin's key list is the PRODUCTION derivation — pk_parse over the installable fixture, not a literal (#340)", () => {
  const RENDER = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "render.sh");
  const IMAGEBUILD = resolve(import.meta.dirname, "..", "..", "bin", "lib", "image", "imagebuild.sh");
  const HELPER_TPL = resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl");
  const SENTENCES = resolve(import.meta.dirname, "..", "..", "bin", "lib", "sentences.sh");
  const PROVIDERKEYS = resolve(import.meta.dirname, "..", "..", "bin", "lib", "providerkeys.sh");
  const MODELS_SRC = resolve(import.meta.dirname, "..", "..", "harness", "fixtures", "models.json");
  const dir = mkdtempSync(join(tmpdir(), "ambient-unset-derived-"));
  try {
    const dst = join(dir, "rendered");
    const r = spawnSync("bash", ["-c",
      `set -euo pipefail
source ${JSON.stringify(RENDER)} || exit 2
source ${JSON.stringify(SENTENCES)} || exit 2
source ${JSON.stringify(IMAGEBUILD)} || exit 2
source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))} || exit 2
source ${JSON.stringify(PROVIDERKEYS)} || exit 2
pk_parse ${JSON.stringify(MODELS_SRC)} || exit 3
[[ -z "$PK_REFUSAL_TEXT" ]] || { printf '%s\\n' "$PK_REFUSAL_TEXT" >&2; exit 4; }
[[ -n "$PK_REQUIRED_LIST" ]] || { echo "pk_parse derived an EMPTY PK_REQUIRED_LIST from the installable fixture" >&2; exit 5; }
printf 'KEYS=%s\\n' "$PK_REQUIRED_LIST"
render_template ${JSON.stringify(dst)} ${JSON.stringify(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.tpl"))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})" "$@" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" \${SENTENCE_ARGS[@]+"\${SENTENCE_ARGS[@]}"} $(seam_dockerfile_render_values)`,
      "render_template",
      'NPM_EXTENSIONS="synthetic-pkg@1.0.0" ',
      "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9",
    ], { encoding: "utf8" });
    assert.equal(r.status, 0, `derived Dockerfile render failed: ${r.stderr}`);
    const keys = /^KEYS=(.*)$/m.exec(r.stdout)?.[1];
    assert.equal(keys, "GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY", "pk_parse over the installable fixture (the same models source the #348 guard derives from) must produce exactly the vector the cross-pin and the ambient probe pin — a rename, reorder or source-change in the production key derivation fails HERE, loudly, instead of drifting the baked unset behind a green literal");
    assert.match(readFileSync(dst, "utf8"), new RegExp(`unset ${keys}`), "the rendered Dockerfile bakes the four-state unset against the list the PRODUCTION derivation produced — pk_parse (bin/lib/providerkeys.sh) is where PK_REQUIRED_LIST comes from (phase_key_gate sets it, bin/lib/slice/interactiveslice.sh renders it), so template+renderer are proven against the real derivation, not a hand-copied literal");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shipped interactive-slice render derives PROVIDER_KEY_NAMES from PK_REQUIRED_LIST — the invocation the cross-pin must mirror (#340)", () => {
  const s = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "slice", "interactiveslicelib", "renderdocker.sh"), "utf8");
  const callAt = s.indexOf('render_template "$DF" "$SCRIPT_DIR/lib/slice/tpl/Dockerfile.tpl"');
  assert.ok(callAt > -1, "the interactive slice renders .sandcastle/Dockerfile from Dockerfile.tpl");
  const block = s.slice(callAt, s.indexOf("|| die", callAt));
  assert.ok(block.length > 0, "the shipped render call is extractable up to its die guard");
  assert.match(
    block,
    /"PROVIDER_KEY_NAMES=\$\{PK_REQUIRED_LIST:-\}"/,
    "the shipped render must pass the pk_parse-derived PK_REQUIRED_LIST as PROVIDER_KEY_NAMES — the ambient-unset cross-pin exercises only template+renderer, so if this invocation ever stops consuming PK_REQUIRED_LIST (renamed var, different source, hard-coded list) the baked pi-work would unset the wrong names while every pin stays green (#340)",
  );
});

test("the #334 handoff reuses the runtime-generated token for forwards.env — no new key material", () => {
  const s = smoke();
  assert.match(s, /printf 'GH_TOKEN=%s\\n' "\$E2E_TOKEN" > "\$STORE\/forwards\.env"/, "the forwards handoff carries the smoke's own generated hex, never a literal");
  assert.match(s, /chmod 600 "\$STORE\/forwards\.env"/, "the forwards file meets the 0600 contract env_require_forward enforces");
});
