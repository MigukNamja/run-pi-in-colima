import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderableModelsFiles } from "../../../../harness/lib/modelsmodes.mjs";
import { tplSha } from "../../../../harness/lib/tplsha.mjs";
import { DF, ROOT, stamp } from "../launcherfixture.mjs";
import { launchScript, npxLog, keygateSandbox } from "./keygate-helpers.mjs";

const TUI_SH = resolve(ROOT, "bin", "tui.sh");
const AFK_SH = resolve(ROOT, "bin", "afk.sh");
const TPL_TUI_SH = resolve(ROOT, "bin", "lib", "slice", "tpl", "tui.sh.tpl");
const LAUNCHERLIB = resolve(ROOT, "bin", "lib", "launcherlib.sh");

function templateBody() {
  return readFileSync(TPL_TUI_SH, "utf8");
}

test("committed bin/tui.sh stays byte-identical to the RENDERED installer template (lockstep)", () => {
  const candidates = renderableModelsFiles(ROOT);
  assert.ok(candidates.length > 0, "no models.json to render from — the committed fixture must exist");
  const shquote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const body =
    'set -euo pipefail\n' +
    'cd "$1"\n' +
    'SCRATCH="$(mktemp -d)"\n' +
    'trap \'rm -rf "$SCRATCH"\' EXIT\n' +
    'source bin/lib/slice/render.sh\n' +
    'source bin/lib/providerkeys.sh\n' +
    'pk_parse "$2"\n' +
    '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$2 is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
    'render_template "$SCRATCH/tui.sh.rendered" bin/lib/slice/tpl/tui.sh.tpl\n' +
    'cmp "$SCRATCH/tui.sh.rendered" bin/tui.sh\n';
  const driver = [
    "set -u",
    "fail=0",
    ...candidates.map(
      (models) =>
        `if ! bash -c ${shquote(body)} lockstep ${JSON.stringify(ROOT)} ${JSON.stringify(models)} 2>&1; then printf 'DIVERGED ${JSON.stringify(models)}\\n'; fail=1; fi`,
    ),
    "exit $fail",
  ].join("\n");
  const r = spawnSync("bash", ["-c", driver], { encoding: "utf8" });
  assert.equal(r.status, 0, `live launcher and rendered template diverged:\n${r.stdout}`);
});

function pinned() {
  return [["template", templateBody()], ["committed tui.sh", readFileSync(TUI_SH, "utf8")], ["launcherlib.sh", readFileSync(LAUNCHERLIB, "utf8")]];
}

test("template + committed launcher: both call the no-arg shared preflight, and the retired tailnet credential is named nowhere (#357, #1332)", () => {
  const body = templateBody();
  const live = readFileSync(TUI_SH, "utf8");
  assert.match(body, /^launcher_preflight$/m, "the template must call the shared preflight with no arguments (the store derives the names, #357)");
  assert.ok(!/__PROVIDER_KEY_NAMES__/.test(body), "the template must not receive a key-name render arg (#357)");
  assert.ok(!body.includes("launcher_preflight GREENPT_API_KEY"), "the template must not hardcode the credential-name list");
  assert.match(live, /^launcher_preflight$/m, "the committed launcher must call the no-arg shared preflight");
  assert.ok(!body.includes("TAILSCALE_AUTHKEY"), "the template must not name the retired Tailscale credential — the sandbox no longer joins the tailnet (#1332)");
  assert.ok(!live.includes("TAILSCALE_AUTHKEY"), "the committed launcher must not name the retired Tailscale credential (#1332)");
});

test("the shared preflight gates via the module — the store owns the names (#357, #126)", () => {
  const lib = readFileSync(LAUNCHERLIB, "utf8");
  assert.match(lib, /env_assert_key_agreement "\$MODELS"/, "the shared preflight calls the module-owned agreement check (#126)");
  assert.match(lib, /source bin\/lib\/envcheck\.sh/, "the shared preflight must source the gate module");
  assert.match(lib, /env_check_permissions "\$ENVF"/, "the shared preflight must gate permissions via the module (#126)");
  assert.match(lib, /env_require_forward "\$FWD" GH_TOKEN/, "the shared preflight keeps GH_TOKEN's separate byte-identical refusal, store-shaped (#357)");
});

test("no adapter keeps the die-on-first key loop or the naive grep (#126, #357)", () => {
  for (const [name, src] of pinned()) {
    assert.ok(!src.includes("for k in"), `${name} must not keep the die-on-first key loop (#126: collect-all + separate GH_TOKEN)`);
    assert.ok(!src.includes("grep -q '^GREENPT_API_KEY"), `${name} must not carry the naive grep`);
  }
});

test("no adapter carries the old warn-only block or the deleted .env provider gate (#357)", () => {
  for (const [name, src] of pinned()) {
    assert.ok(!src.includes("has no key"), `${name} must not carry the old warn-only block`);
    assert.ok(!src.includes("env_require_provider_keys"), `${name} must not carry the deleted .env provider gate (#357)`);
  }
});

test("committed bin/afk.sh (the other adapter) also calls the no-arg shared preflight (#357)", () => {
  const src = readFileSync(AFK_SH, "utf8");
  assert.match(src, /^launcher_preflight$/m);
  assert.ok(!src.includes("launcher_preflight "), "the AFK launcher passes no names — the store derives them (#357)");
  assert.match(readFileSync(LAUNCHERLIB, "utf8"), /env_require_forward "\$FWD" GH_TOKEN/);
  assert.ok(!src.includes("for k in"), "no die-on-first key loop in the AFK launcher (#126)");
});

test("#153: stale/missing render stamp refuses the launch before any re-pin or build", () => {
  const stale = keygateSandbox(null);
  try {
    const content = DF.replace(tplSha("Dockerfile.tpl"), "b".repeat(64));
    writeFileSync(join(stale, ".sandcastle", "Dockerfile"), content);
    const r = launchScript(stale, "tui.sh");
    assert.notEqual(r.status, 0, "stale stamp (foreign template hash): the launch must refuse");
    assert.match(r.stderr, /rendered from an older template/, "stale stamp: the refusal names the drift");
    assert.match(r.stderr, /bin\/init-repo\.sh/, "stale stamp: the refusal carries the remedy");
    assert.deepEqual(npxLog(stale), [], "stale stamp: no build, no runner — the refusal precedes everything");
    assert.equal(readFileSync(join(stale, ".sandcastle", "Dockerfile"), "utf8"), content, "stale stamp: no re-pin happened either");
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }
  const missing = keygateSandbox(null);
  try {
    const content = DF.replace(stamp("Dockerfile.tpl"), "");
    writeFileSync(join(missing, ".sandcastle", "Dockerfile"), content);
    const r = launchScript(missing, "tui.sh");
    assert.notEqual(r.status, 0, "missing stamp (pre-stamp installer render): the launch must refuse");
    assert.match(r.stderr, /rendered from an older template/, "missing stamp: the refusal names the drift");
    assert.match(r.stderr, /bin\/init-repo\.sh/, "missing stamp: the refusal carries the remedy");
    assert.deepEqual(npxLog(missing), [], "missing stamp: no build, no runner — the refusal precedes everything");
    assert.equal(readFileSync(join(missing, ".sandcastle", "Dockerfile"), "utf8"), content, "missing stamp: no re-pin happened either");
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});
