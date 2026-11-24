import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readAllFiles } from "../harness/lib/readall.mjs";
import { fakeBinary } from "../harness/lib/fakebinary.mjs";

/**
 * Seam: ticket #316 — offline backward-compatibility contract. The checked-in
 * fixture (harness/fixtures/compatroundtrip, see its PROVENANCE.md) is the
 * rendered-artifact set this repo's installer wrote at pinned commit
 * 066e1e5c61a79365496a62b7a9b812f4c43aba6d (the version axis — the repo has
 * no tags). The current installer re-provisions a materialized copy fully
 * offline (--skip-build, docker/npm neutralized on PATH) and the suite
 * asserts the result is consumable: the launcher preflight matrix passes as
 * bin/tui.sh runs it, the host-owned .env is byte-preserved, the models
 * baseline is read not clobbered, shipped libraries are current, and the old
 * Dockerfile/launcher shapes upgrade in place. A second run mutates the
 * fixture the way an old version would have written it and must fail with
 * the reason named.
 *
 * The fixture borrows the checkout's node_modules (the offline harness
 * neutralizes npm, so it cannot install its own). That directory is shared
 * with the sandbox through the bind mount, so it routinely holds the HOST's
 * esbuild platform while the test runs under the sandbox's node: a plain
 * symlink then trips the installer's wrong-platform repair, which needs npm
 * and dies. The borrow is therefore a per-package link farm whose @esbuild
 * family always carries a directory for the running platform (the real one
 * when the host installed a matching toolchain, a stub otherwise) — the
 * platform gate is not this seam's subject, the offline upgrade is.
 */

const ROOT = resolve(import.meta.dirname, "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const RENDER = resolve(ROOT, "bin", "lib", "slice", "render.sh");
const SENTENCES = resolve(ROOT, "bin", "lib", "sentences.sh");
const SHIPMANIFEST = resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh");
const PROVIDERKEYS = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const PIMIRROR = resolve(ROOT, "bin", "lib", "image", "pimirror.sh");
const TPL_DIR = resolve(ROOT, "bin", "lib", "slice", "tpl");
const FIXTURE = resolve(import.meta.dirname, "..", "harness", "fixtures", "compatroundtrip");
const SCAFFOLD = join(FIXTURE, "scaffold");
const HOST_STATE = join(FIXTURE, "host-state");

const PIN = "066e1e5c61a79365496a62b7a9b812f4c43aba6d";
const ERA_MODEL_REF = "greenpt/glm-5.3-flash";
const CANARY = "COMPAT_CANARY=keep-me";
const SPAWN_TIMEOUT = 120000;
const LAUNCHERS = ["bin/afk.sh", "bin/tui.sh"];

const NPM_EXTENSIONS = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];

const TOOLS = [
  "awk", "basename", "bash", "cat", "chmod", "cmp", "comm", "cp", "cut", "date", "diff", "dirname", "du", "env",
  "expr", "false", "find", "git", "grep", "head", "id", "jq", "ln", "ls", "mkdir", "mktemp", "mv", "node",
  "paste", "printf", "readlink", "rm", "rmdir", "sed", "sh", "sha256sum", "shasum", "sleep", "sort", "stat",
  "tail", "tee", "test", "touch", "tr", "true", "uname", "uniq", "wc", "xargs",
];

function sh(script, { cwd = ROOT, home = process.env.HOME, path = process.env.PATH } = {}) {
  const r = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    cwd,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: path, HOME: home, TMPDIR: tmpdir() },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function fixtureEnvBytes() {
  return readFileSync(join(HOST_STATE, "sandcastle.env"));
}

function existAll(root, relPaths) {
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

function eraScaffoldFile(relative) {
  return readFileSync(join(SCAFFOLD, relative));
}

function containerPlatform() {
  const esbuild = JSON.parse(readFileSync(join(ROOT, "node_modules", "esbuild", "package.json"), "utf8"));
  const plat = `linux-${process.arch}`;
  return { plat, version: esbuild.optionalDependencies?.[`@esbuild/${plat}`] ?? "" };
}

function linkNodeModules(dst) {
  const src = join(ROOT, "node_modules");
  const plat = `${process.platform}-${process.arch}`;
  const box = containerPlatform();
  mkdirSync(join(dst, "@esbuild"), { recursive: true });
  for (const entry of readdirSync(src)) {
    if (entry === "@esbuild") continue;
    symlinkSync(join(src, entry), join(dst, entry));
  }
  const linked = new Set();
  for (const entry of readdirSync(join(src, "@esbuild"))) {
    symlinkSync(join(src, "@esbuild", entry), join(dst, "@esbuild", entry));
    linked.add(entry);
  }
  if (!linked.has(plat)) mkdirSync(join(dst, "@esbuild", plat), { recursive: true });
  if (!linked.has(box.plat)) stubPlatformPackage(join(dst, "@esbuild", box.plat), box.plat, box.version);
}

function stubPlatformPackage(dir, plat, version) {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: `@esbuild/${plat}`, version }, null, 2)}\n`);
  const real = join(ROOT, ".sandcastle", "esbuild-cache", version, plat, "bin", "esbuild");
  writeFileSync(join(dir, "bin", "esbuild"), existsSync(real) ? readFileSync(real) : fakeBinary(plat), { mode: 0o755 });
}

function materialize(work, { modelRefMutation = "" } = {}) {
  const repo = join(work, "repo");
  cpSync(SCAFFOLD, repo, { recursive: true });
  cpSync(join(HOST_STATE, "sandcastle.env"), join(repo, ".sandcastle", ".env"));
  chmodSync(join(repo, ".sandcastle", ".env"), 0o600);
  for (const name of ["image-build-hash", "image-build-hash-afk"]) {
    cpSync(join(HOST_STATE, name), join(repo, ".sandcastle", `.${name}`));
  }
  appendFileSync(join(repo, ".sandcastle", ".env"), `${CANARY}\n`);
  if (modelRefMutation) {
    const tuiPath = join(repo, ".sandcastle", "tui.mts");
    const era = `const MODEL_REF = "${ERA_MODEL_REF}";`;
    const mutated = `const MODEL_REF = "${modelRefMutation}";`;
    const bytes = readFileSync(tuiPath, "utf8");
    assert.ok(bytes.includes(era), "the era tui.mts must carry the qualified MODEL_REF the mutation replaces");
    writeFileSync(tuiPath, bytes.replace(era, mutated));
  }
  const init = sh(
    "git init -q" +
      " && git config user.email compat-fixture@example.invalid" +
      " && git config user.name 'compat fixture'" +
      " && git add -A && git commit -qm 'provisioned host state at the pinned era'",
    { cwd: repo },
  );
  assert.equal(init.status, 0, `fixture repo materialization failed: ${init.stderr}`);
  linkNodeModules(join(repo, "node_modules"));

  const home = join(work, "home");
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules"), { recursive: true });
  cpSync(join(SCAFFOLD, ".sandcastle", "models.json"), join(home, ".pi", "agent", "models.json"));
  const writes = NPM_EXTENSIONS.map((pkg) => {
    const pkgDir = join(home, ".pi", "agent", "npm", "node_modules", pkg);
    return `mkdir -p ${JSON.stringify(pkgDir)} && printf '%s\\n' ${JSON.stringify(JSON.stringify({ name: pkg, version: "9.9.9" }) + "\\n")} > ${JSON.stringify(join(pkgDir, "package.json"))}`;
  }).join(" && ");
  const pkgs = spawnSync("bash", ["-c", writes], { encoding: "utf8" });
  assert.equal(pkgs.status, 0, `extension stubs failed: ${pkgs.stderr}`);

  const pathDir = join(work, "path");
  mkdirSync(pathDir);
  const tools = spawnSync(
    "bash",
    [
      "-c",
      `dir=${JSON.stringify(pathDir)}\nfor t in "$@"; do for b in /usr/bin /bin /usr/local/bin /opt/homebrew/bin; do if [ -e "$b/$t" ]; then ln -s "$b/$t" "$dir/$t"; break; fi; done; done`,
      "tools",
      ...TOOLS,
    ],
    { encoding: "utf8" },
  );
  assert.equal(tools.status, 0, `tool symlink farm failed: ${tools.stderr}`);
  writeFileSync(join(pathDir, "docker"), "#!/bin/sh\ncase \"$1\" in info) exit 0; esac\nexit 1\n");
  writeFileSync(join(pathDir, "gh"), "#!/bin/sh\nexit 1\n");
  writeFileSync(join(pathDir, "npm"), '#!/bin/sh\nprintf "npm neutralized: the offline harness must not invoke npm\\n" >&2\nexit 127\n');
  writeFileSync(join(pathDir, "pi"), "#!/bin/sh\necho 1.2.3\n");
  for (const shim of ["docker", "gh", "npm", "pi"]) chmodSync(join(pathDir, shim), 0o755);

  return { repo, home, pathDir };
}

function runInstaller(m) {
  const r = spawnSync("bash", [INSTALLER, m.repo, "--skip-build"], {
    encoding: "utf8",
    cwd: m.repo,
    timeout: SPAWN_TIMEOUT,
    env: { PATH: m.pathDir, HOME: m.home, TMPDIR: tmpdir() },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function launcherPreflightScript(m) {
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

function liveStoreFixture(m) {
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

function runMatrixScript(work, m, script) {
  const file = join(work, "preflight-matrix.sh");
  writeFileSync(file, script);
  return sh(`bash ${JSON.stringify(file)}`, { cwd: m.repo, home: m.home, path: m.pathDir });
}

function renderDockerfile(work, tplName, m) {
  const dst = join(work, `render-${tplName}`);
  const stampVar = tplName === "Dockerfile.tpl" ? "PIMIRROR_TPL_SHA_DOCKERFILE" : "PIMIRROR_TPL_SHA_DOCKERFILE_AFK";
  const script = [
    "set -euo pipefail",
    `source ${JSON.stringify(RENDER)}`,
    `source ${JSON.stringify(SENTENCES)}`,
    `source ${JSON.stringify(PIMIRROR)}`,
    `source ${JSON.stringify(PROVIDERKEYS)}`,
    `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "image", "imagebuild.sh"))}`,
    `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "seamcontract.sh"))}`,
    `pk_parse ${JSON.stringify(join(m.home, ".pi", "agent", "models.json"))}`,
    `NPM_LIST=$(printf '"%s" ' ${NPM_EXTENSIONS.map((p) => JSON.stringify(p)).join(" ")})`,
    `NPM_LIST="$(pimirror_decorate_list "$NPM_LIST")"`,
    `render_template ${JSON.stringify(dst)} ${JSON.stringify(join(TPL_DIR, tplName))} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})" "NPM_EXTENSIONS=$NPM_LIST" "PI_CLI_PKG=$(pimirror_cli_pkg)" "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST"  "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values)`,
    `pimirror_stamp_append ${JSON.stringify(dst)} ${tplName} "$${stampVar}"`,
  ].join("\n");
  const r = sh(script, { cwd: work, home: m.home, path: m.pathDir });
  assert.equal(r.status, 0, `fresh render of ${tplName} failed: ${r.stderr}`);
  return readFileSync(dst);
}

test("the pinned fixture is exactly the pre-mounted-config, pre-render-stamp artifact set the provenance note declares", () => {
  const provenance = readFileSync(join(FIXTURE, "PROVENANCE.md"), "utf8");
  assert.ok(provenance.includes(PIN), "the provenance note must name the pin commit the suite materializes from");

  const eraDockerfile = eraScaffoldFile(".sandcastle/Dockerfile");
  assert.ok(
    eraDockerfile.includes("COPY models.json /home/agent/.pi/agent/models.json"),
    "the era interactive Dockerfile bakes models.json (the mounted-config shape came later)",
  );
  const eraDfa = eraScaffoldFile(".sandcastle/Dockerfile.afk");
  assert.ok(eraDfa.includes("COPY .sandcastle/models.json"), "the era AFK Dockerfile bakes models.json");
  assert.ok(!eraDockerfile.includes(["ADR", "0010"].join("-") + " render stamp"), "the era Dockerfile predates the render stamp");
  assert.ok(!eraDfa.includes(["ADR", "0010"].join("-") + " render stamp"), "the era Dockerfile.afk predates the render stamp");

  const eraTui = eraScaffoldFile(".sandcastle/tui.mts");
  assert.ok(eraTui.includes(`const MODEL_REF = "${ERA_MODEL_REF}";`), "the era tui.mts carries the qualified baked MODEL_REF");

  assert.ok(!existsSync(join(SCAFFOLD, ".sandcastle", "entrypoint.sh")), "the era scaffold predates entrypoint.sh");
  assert.ok(existsSync(join(SCAFFOLD, ".sandcastle", "models.json")), "the era models.json is present for the untrack migration");
  assert.ok(existsSync(join(SCAFFOLD, ".sandcastle", "advisor.json")), "the era advisor.json is present for the untrack migration");

  const eraAfkSh = eraScaffoldFile("bin/afk.sh");
  const eraTuiSh = eraScaffoldFile("bin/tui.sh");
  assert.ok(!eraAfkSh.includes("launcher_preflight"), "the era AFK launcher predates the launcherlib preflight");
  assert.ok(!eraTuiSh.includes("launcher_preflight"), "the era interactive launcher predates the launcherlib preflight");
});

test("a stubbed platform package with the lock's version satisfies the installer's gate, so no npm and no fetch is reached", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-platstub-"));
  try {
    const nm = join(work, "node_modules");
    mkdirSync(join(nm, "@esbuild"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules", "esbuild"), join(nm, "esbuild"));
    const plat = containerPlatform().plat === "linux-x64" ? "linux-arm64" : "linux-x64";
    const versions = JSON.parse(readFileSync(join(ROOT, "node_modules", "esbuild", "package.json"), "utf8")).optionalDependencies;
    for (const p of [plat, containerPlatform().plat]) stubPlatformPackage(join(nm, "@esbuild", p), p, versions[`@esbuild/${p}`]);
    const pathDir = join(work, "path");
    mkdirSync(pathDir);
    writeFileSync(join(pathDir, "npm"), '#!/bin/sh\nprintf "npm neutralized: the offline harness must not invoke npm\\n" >&2\nexit 127\n');
    for (const shim of ["npm"]) chmodSync(join(pathDir, shim), 0o755);
    const r = spawnSync(
      "bash",
      ["-c", `set -euo pipefail\nsource ${JSON.stringify(join(ROOT, "bin", "lib", "nodedeps.sh"))}\nnd_require_host_platform node_modules ${plat} fixture\nprintf '%s\\n' "\${ESBUILD_BINARY_PATH-}"`],
      { cwd: work, encoding: "utf8", env: { PATH: `${pathDir}:${process.env.PATH}`, HOME: work, TMPDIR: tmpdir() } },
    );
    assert.equal(r.status, 0, `the stubbed package must satisfy the platform gate:\n${r.stderr.slice(-1500)}`);
    assert.ok(!/npm neutralized/.test(r.stderr), `the repair must not reach for npm when the package is present:\n${r.stderr.slice(-1500)}`);
    assert.ok(existsSync(join(nm, "@esbuild", plat, "bin", "esbuild")), "the stub the fixture wrote is the package the gate accepted");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("the current installer re-provisions the pinned old scaffold offline and the result is consumable", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-"));
  try {
    const m = materialize(work);
    const run = runInstaller(m);
    assert.equal(
      run.status,
      0,
      `the installer must upgrade the pinned scaffold offline\n--- stderr tail ---\n${run.stderr.slice(-2000)}`,
    );
    assert.ok(!/^ERROR:/m.test(run.stderr), `an offline upgrade must not die: ${run.stderr.slice(-2000)}`);
    assert.match(
      run.stdout,
      /Sandbox ready — ONE provisioning, TWO launchers \(the mode choice is run-time only\)\./,
      "the run must end in the done banner (bin/lib/initrepolib/donesummary.sh) — a silent tail would hide every later phase's outcome",
    );

    const tuiSh = readFileSync(join(m.repo, "bin", "tui.sh"), "utf8");
    assert.ok(tuiSh.includes("launcher_preflight"), "the upgraded interactive launcher must carry the launcherlib preflight");
    const afkSh = readFileSync(join(m.repo, "bin", "afk.sh"), "utf8");
    assert.ok(afkSh.includes("launcher_preflight"), "the upgraded AFK launcher must carry the launcherlib preflight");

    const ref = sh(`source ${JSON.stringify(PROVIDERKEYS)} && pk_prev_model_ref .sandcastle/tui.mts`, { cwd: m.repo });
    assert.equal(ref.status, 0, `pk_prev_model_ref failed: ${ref.stderr}`);
    assert.equal(
      ref.stdout.trim(),
      ERA_MODEL_REF,
      "the regenerated tui.mts must keep the old baked model reference binding",
    );

    const modelsAfter = readFileSync(join(m.repo, ".sandcastle", "models.json"));
    assert.ok(
      modelsAfter.equals(eraScaffoldFile(".sandcastle/models.json")),
      "the models baseline must be read, not clobbered: bytes survive the round trip unchanged",
    );
    const tracked = sh("git ls-files .sandcastle/models.json", { cwd: m.repo });
    assert.equal(
      tracked.stdout.trim(),
      "",
      "the untrack migration must have run: the regenerated-every-provision baseline is no longer tracked",
    );

    const envAfter = readFileSync(join(m.repo, ".sandcastle", ".env"));
    assert.ok(
      envAfter.equals(Buffer.concat([fixtureEnvBytes(), Buffer.from(`${CANARY}\n`)])),
      "the host-owned .env is write-once: the installer must leave its bytes (canary included) untouched",
    );

    const entries = sh(`source ${JSON.stringify(SHIPMANIFEST)} && printf '%s\\n' "\${SHIPMANIFEST_ENTRIES[@]}"`);
    assert.equal(entries.status, 0, `reading SHIPMANIFEST_ENTRIES failed: ${entries.stderr}`);
    const entryList = entries.stdout.split("\n").filter(Boolean);
    const existSet = existAll(m.repo, entryList);
    const shippedBytes = readAllFiles(m.repo, entryList);
    const currentBytes = readAllFiles(ROOT, entryList);
    for (const entry of entryList) {
      assert.ok(existSet.has(entry), `shipped manifest entry ${entry} must exist in the upgraded fixture`);
      if (!LAUNCHERS.includes(entry)) {
        assert.ok(
          shippedBytes.get(entry).equals(currentBytes.get(entry)),
          `shipped ${entry} must be the current version, byte for byte`,
        );
      }
    }
    assert.ok(!readFileSync(join(m.repo, "bin", "afk.sh")).equals(eraScaffoldFile("bin/afk.sh")),
      "the era AFK launcher must have been upgraded in place");
    assert.ok(!readFileSync(join(m.repo, "bin", "tui.sh")).equals(eraScaffoldFile("bin/tui.sh")),
      "the era interactive launcher must have been upgraded in place");

    const parse = sh("bash -n bin/afk.sh && bash -n bin/tui.sh && bash -n .sandcastle/entrypoint.sh", { cwd: m.repo });
    assert.equal(parse.status, 0, `the upgraded launchers and entrypoint must parse clean: ${parse.stderr}`);
    assert.ok(existsSync(join(m.repo, ".sandcastle", "entrypoint.sh")), "the entrypoint wrapper must have been created");
    assert.match(
      run.stderr,
      /does not exist yet/,
      "with --skip-build offline the expected outcome is the image-does-not-exist warning, not a build",
    );

    const dfaAfter = readFileSync(join(m.repo, ".sandcastle", "Dockerfile.afk"));
    assert.ok(dfaAfter.equals(renderDockerfile(work, "Dockerfile.afk.tpl", m)),
      "the upgraded Dockerfile.afk must equal a fresh render of the current template (same pins)");
    const dfAfter = readFileSync(join(m.repo, ".sandcastle", "Dockerfile"));
    assert.ok(dfAfter.equals(renderDockerfile(work, "Dockerfile.tpl", m)),
      "the upgraded interactive Dockerfile must equal a fresh render of the current template (same pins)");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("the post-upgrade preflight matrix refuses store-absent, then the era .env's valued lines, then passes once the store is live and .env is names-only", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-preflight-"));
  try {
    const m = materialize(work);
    const run = runInstaller(m);
    assert.equal(run.status, 0, `the installer round trip must succeed first: ${run.stderr.slice(-2000)}`);

    const matrix = launcherPreflightScript(m);
    const before = runMatrixScript(work, m, matrix.script);
    assert.notEqual(before.status, 0, "no store on the host: the post-upgrade launcher must refuse (#357: launching fails closed)");
    assert.match(before.stderr, /no credential-proxy store at .* — the store is the one credential source/);
    assert.match(before.stderr, /run bin\/bootstrap-store\.sh/, "the refusal must name the fresh-host remedy");
    assert.match(before.stderr, /run bin\/migrate-proxy-stage1\.sh/, "the refusal must name the era-.env remedy");

    liveStoreFixture(m);
    const namesOnly = runMatrixScript(work, m, matrix.script);
    assert.notEqual(namesOnly.status, 0, "the era .env carries valued provider lines: proxy mode is names-only, the preflight must refuse");
    assert.match(namesOnly.stderr, /2 provider key line\(s\) for \[GREENPT_API_KEY, TENSORX_API_KEY\] in \.sandcastle\/\.env while the store is live and \.sandcastle\/models\.json still declares env refs — the migration is half-done/);
    assert.match(namesOnly.stderr, /run bin\/migrate-proxy-stage1\.sh — it moves the values into the store and rewrites \.sandcastle\/models\.json to the proxy shape/);

    const envPath = join(m.repo, ".sandcastle", ".env");
    const migrated = readFileSync(envPath, "utf8")
      .split("\n")
      .filter((l) => !/^(GREENPT_API_KEY|TENSORX_API_KEY|GH_TOKEN|COMPAT_CANARY)=/.test(l))
      .join("\n");
    writeFileSync(envPath, migrated);
    chmodSync(envPath, 0o600);
    const modelsPath = join(m.repo, ".sandcastle", "models.json");
    const models = JSON.parse(readFileSync(modelsPath, "utf8"));
    for (const p of Object.values(models.providers)) if (p.apiKey?.startsWith("${")) p.apiKey = "no key required";
    writeFileSync(modelsPath, JSON.stringify(models, null, 2) + "\n");
    const after = runMatrixScript(work, m, matrix.script);
    assert.equal(
      after.status,
      0,
      `after the store is live and .env is names-only the preflight matrix must pass\n--- stderr ---\n${after.stderr.slice(-2000)}`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("an old-version mutation the copied set cannot serve fails the re-provision with the reason named", () => {
  const work = mkdtempSync(join(tmpdir(), "compatrt-mutation-"));
  try {
    const m = materialize(work, { modelRefMutation: "gone/old-model" });
    const run = runInstaller(m);
    assert.notEqual(run.status, 0, "a MODEL_REF the copied provider set cannot resolve must fail the upgrade");
    assert.match(
      run.stderr,
      /provider 'gone', which the copied set no longer has/,
      "the failure must name the reason: the provider is gone from the copied set",
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
