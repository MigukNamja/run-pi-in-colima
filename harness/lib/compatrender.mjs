import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { NPM_EXTENSIONS, PIMIRROR, PROVIDERKEYS, RENDER, ROOT, SENTENCES, TPL_DIR, sh } from "./compatenv.mjs";

export function launcherPreflightScript(m) {
  const tuiSh = readFileSync(join(m.repo, "bin", "tui.sh"), "utf8");
  const spec = /^launcher_parse_args "([^"]+)"/m.exec(tuiSh)?.[1];
  assert.ok(/^launcher_preflight$/m.test(tuiSh), "the upgraded bin/tui.sh must call the no-arg shared preflight (#357: the store derives the names)");
  assert.ok(spec, "the upgraded bin/tui.sh must bake a launcher_parse_args spec");
  return {
    spec,
    script: [
      "set -euo pipefail",
      `source bin/lib/envcheck.sh`,
      `source bin/lib/nodedeps.sh`,
      `source bin/lib/launcherlib.sh`,
      `launcher_parse_args "${spec}" run`,
      `launcher_preflight`,
      `env_require_launch_credential .sandcastle/.env TAILSCALE_AUTHKEY`,
      `plat=\$(node -p "process.platform + '-' + process.arch")`,
      `nd_require_host_platform node_modules "\$plat" bin/tui.sh`,
    ].join("\n"),
  };
}

export function liveStoreFixture(m) {
  const storeDir = join(m.home, ".sandcastle-secrets");
  mkdirSync(storeDir, { recursive: true });
  writeFileSync(join(storeDir, "providers.json"), JSON.stringify({
    version: 1,
    providers: {
      greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 8081, apiKeyEnv: "GREENPT_API_KEY" },
      tensorx: { upstream: "https://api.tensorx.invalid/v1", port: 8083, apiKeyEnv: "TENSORX_API_KEY" },
    },
  }, null, 2) + "\n");
  writeFileSync(join(storeDir, "provider-keys.env"), "GREENPT_API_KEY=dummy\nTENSORX_API_KEY=dummy\n", { mode: 0o600 });
  writeFileSync(join(storeDir, "forwards.env"), "GH_TOKEN=dummy\nTAILSCALE_AUTHKEY=dummy\n", { mode: 0o600 });
}

export function runMatrixScript(work, m, script) {
  const file = join(work, "preflight-matrix.sh");
  writeFileSync(file, script);
  return sh(`bash ${JSON.stringify(file)}`, { cwd: m.repo, home: m.home, path: m.pathDir });
}

export function renderDockerfile(work, tplName, m) {
  const dst = join(work, `render-${tplName}`);
  const stampVar = tplName === "Dockerfile.tpl" ? "PIMIRROR_TPL_SHA_DOCKERFILE" : "PIMIRROR_TPL_SHA_DOCKERFILE_AFK";
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(RENDER)}`,
    `source ${JSON.stringify(SENTENCES)}`,
    `source ${JSON.stringify(PIMIRROR)}`,
    `source ${JSON.stringify(PROVIDERKEYS)}`,
    `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"))}`,
    `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))}`,
    `pk_parse ${JSON.stringify(join(m.home, ".pi", "agent", "models.json"))}`,
    `NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS.map((p) => JSON.stringify(p)).join(" ")})`,
    `NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"`,
    `render_template ${JSON.stringify(dst)} ${JSON.stringify(join(TPL_DIR, tplName))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})" "NPM_EXTENSIONS=$NPM_LIST" "PI_CLI_PKG=$(pimirror_cli_pkg)" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST"  $(seam_dockerfile_render_values)`,
    `pimirror_stamp_append ${JSON.stringify(dst)} ${tplName} "$${stampVar}"`,
  ].join("\n");
  const r = sh(script, { cwd: work, home: m.home, path: m.pathDir });
  assert.equal(r.status, 0, `fresh render of ${tplName} failed: ${r.stderr}`);
  return readFileSync(dst);
}
