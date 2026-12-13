import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { NPM_EXTENSIONS, PIMIRROR, PROVIDERKEYS, RENDER, ROOT, TPL_DIR, sh } from "./compatenv.mjs";

export function launcherPreflightScript(m) {
  assert(m !== null && typeof m === "object", `launcherPreflightScript rendered the preflight script for ${JSON.stringify(m)}, and it reads the upgraded launcher out of that fixture — anything else reads from the harness directory and reports a launcher this tree never wrote`);
  assert(m.repo?.length > 0, `launcherPreflightScript read bin/tui.sh out of ${JSON.stringify(m.repo)}, and an empty value reads it from the harness directory — the spec it extracts belongs to this tree's launcher rather than the fixture's upgraded one`);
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
      `env_require_launch_credential .sandcastle/.env GH_TOKEN`,
      `plat=\$(node -p "process.platform + '-' + process.arch")`,
      `nd_require_host_platform node_modules "\$plat" bin/tui.sh`,
    ].join("\n"),
  };
}

export function liveStoreFixture(m) {
  assert(m !== null && typeof m === "object", `liveStoreFixture built the secret store for ${JSON.stringify(m)}, and it writes the store under that fixture's HOME — anything else writes it into the harness's own HOME and the run reads the operator's real credentials`);
  assert(m.home?.length > 0, `liveStoreFixture built the secret store under ${JSON.stringify(m.home)}, and an empty value writes it relative to the harness directory — the preflight then finds a store that belongs to no fixture`);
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
  writeFileSync(join(storeDir, "forwards.env"), "GH_TOKEN=dummy\n", { mode: 0o600 });
  assert(existsSync(join(storeDir, "providers.json")), `liveStoreFixture built the store at ${JSON.stringify(storeDir)} and providers.json is not in it, and the preflight reads the provider list from that file — a missing one fails the preflight on the store rather than on the credential the matrix is about`);
}

export function runMatrixScript(work, m, script) {
  assert(work?.length > 0, `runMatrixScript wrote the preflight matrix to ${JSON.stringify(join(work, "preflight-matrix.sh"))}, and an empty value writes it beside the harness — a second matrix run overwrites the first while it is still executing`);
  assert(script?.length > 0, `runMatrixScript wrote ${JSON.stringify(script?.length)} bytes of the preflight matrix into ${JSON.stringify(work)}, and an empty script exits 0 having run nothing — every case in the matrix reports a pass it never attempted`);
  const file = join(work, "preflight-matrix.sh");
  writeFileSync(file, script);
  return sh(`bash ${JSON.stringify(file)}`, { cwd: m.repo, home: m.home, path: m.pathDir });
}

export function renderDockerfile(work, tplName, m) {
  assert(work?.length > 0, `renderDockerfile rendered ${JSON.stringify(tplName)} into ${JSON.stringify(work)}, and an empty value renders it beside the harness — two templates rendered in the same run overwrite each other's output`);
  assert(tplName?.length > 0, `renderDockerfile rendered ${JSON.stringify(tplName)} from ${JSON.stringify(TPL_DIR)}, and the name selects the template and which stamp variable it carries — an empty name renders nothing and the stamp the run compares is the previous one`);
  const dst = join(work, `render-${tplName}`);
  const stampVar = tplName === "Dockerfile.tpl" ? "PIMIRROR_TPL_SHA_DOCKERFILE" : "PIMIRROR_TPL_SHA_DOCKERFILE_AFK";
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(RENDER)}`,
    `source ${JSON.stringify(PIMIRROR)}`,
    `source ${JSON.stringify(PROVIDERKEYS)}`,
    `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"))}`,
    `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "seamcontract.sh"))}`,
    `pk_parse ${JSON.stringify(join(m.home, ".pi", "agent", "models.json"))}`,
    `NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS.map((p) => JSON.stringify(p)).join(" ")})`,
    `NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"`,
    `render_template ${JSON.stringify(dst)} ${JSON.stringify(join(TPL_DIR, tplName))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(ROOT, "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})" "NPM_EXTENSIONS=$NPM_LIST" "PI_CLI_PKG=$(pimirror_cli_pkg)" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST"  $(seam_dockerfile_render_values)`,
    `pimirror_stamp_append ${JSON.stringify(dst)} ${tplName} "$${stampVar}"`,
  ].join("\n");
  const r = sh(script, { cwd: work, home: m.home, path: m.pathDir });
  assert.equal(r.status, 0, `fresh render of ${tplName} failed: ${r.stderr}`);
  return readFileSync(dst);
}
