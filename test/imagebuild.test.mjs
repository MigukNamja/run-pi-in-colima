import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh");
const MODULES = ["build.sh", "smoke.sh", "pistate.sh", "frontend.sh"].map((f) => resolve(import.meta.dirname, "..", "bin", "lib", "imagebuildlib", f));


function stubs(dir, { withShasum = true } = {}) {
  const bin = join(dir, "bin-stub");
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      'printf \'%s\\n\' "docker $*" >> "$DOCKER_LOG"',
      'if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then',
      '  if [ -n "${DOCKER_INSPECT_IDFILE:-}" ] && [ -s "$DOCKER_INSPECT_IDFILE" ]; then',
      '    sed -n "1p" "$DOCKER_INSPECT_IDFILE"',
      '    tail -n +2 "$DOCKER_INSPECT_IDFILE" > "$DOCKER_INSPECT_IDFILE.tmp" && mv "$DOCKER_INSPECT_IDFILE.tmp" "$DOCKER_INSPECT_IDFILE"',
      "  fi",
      '  exit "${DOCKER_INSPECT_EXIT:-0}"',
      "fi",
      'if [ "$1" = "rmi" ] && [ -n "${DOCKER_RMI_EXIT:-}" ]; then exit "$DOCKER_RMI_EXIT"; fi',
      'if [ "$1" = "builder" ] && [ -n "${DOCKER_PRUNE_EXIT:-}" ]; then exit "$DOCKER_PRUNE_EXIT"; fi',
      "exit 0",
    ].join("\n"),
  );
  writeFileSync(join(bin, "npx"), '#!/usr/bin/env bash\nprintf \'%s\\n\' "npx $*" >> "$NPX_LOG"\nexit 0\n');
  writeFileSync(
    join(bin, "pi"),
    [
      '#!/usr/bin/env bash',
      'if [ -n "${PI_FAIL:-}" ]; then exit 1; fi',
      'printf \'%s\\n\' "${PI_VERSION:-1.2.3}"',
    ].join("\n"),
  );
  if (withShasum && existsSync("/usr/bin/shasum")) {
    symlinkSync("/usr/bin/shasum", join(bin, "shasum"));
  }
  for (const b of ["bash", "cat", "awk", "sha256sum", "sed", "head"]) {
    if (existsSync(`/usr/bin/${b}`)) symlinkSync(`/usr/bin/${b}`, join(bin, b));
  }
  for (const f of ["docker", "npx", "pi"]) chmodSync(join(bin, f), 0o755);
  return bin;
}

function inputs(dir) {
  writeFileSync(join(dir, "a.txt"), "alpha payload\n");
  writeFileSync(join(dir, "b.txt"), "beta payload\n");
}

function run(dir, caseScript, { withShasum = true, extraEnv = {} } = {}) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", `source "$LIB" && ${caseScript}`], {
    encoding: "utf8",
    cwd: dir,
    env: {
      ...process.env,
      LIB,
      PATH: `${stubs(dir, { withShasum })}:${process.env.PATH}`,
      DOCKER_LOG: join(dir, "docker.log"),
      NPX_LOG: join(dir, "npx.log"),
      ...extraEnv,
    },
  });
}

function calls(dir, log) {
  const f = join(dir, log);
  return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : [];
}

const dockerCalls = (dir) => calls(dir, "docker.log");
const npxCalls = (dir) => calls(dir, "npx.log");


function ensureFixture(dir) {
  writeFileSync(join(dir, "df"), "FROM scratch\nCOPY . /app\n");
  writeFileSync(join(dir, "epi"), "#!/bin/sh\nexec \"$@\"\n");
}

function ensureHash(dir) {
  return createHash("sha256").update(readFileSync(join(dir, "df"))).update(readFileSync(join(dir, "epi"))).digest("hex");
}

function seedHash(dir) {
  writeFileSync(join(dir, "hashf"), ensureHash(dir) + "\n");
}

test("module exists with the policy functions", () => {
  assert.ok(existsSync(LIB), "bin/lib/imagebuild.sh must exist");
  const srcs = [LIB, ...MODULES].map((p) => readFileSync(p, "utf8"));
  for (const fn of ["image_tag_from_runner()", "image_hash_compute()", "image_up_to_date()", "image_build()", "image_cache_defeat()", "image_build_forced()", "image_build_maybe_forced()", "image_ensure()", "image_smoke_afk()", "image_hash_write()", "pi_state_packages()", "pi_state_manifest()", "pi_state_fresh()", "pi_state_write()", "pi_state_diff()", "frontend_baked_read()", "frontend_label_read()", "frontend_label_stamp()", "frontend_tree_ensure()"]) {
    const hits = srcs.filter((s) => s.includes(fn)).length;
    assert.equal(hits, 1, `the policy must define ${fn} exactly once across the entry and its topic modules, found ${hits}`);
  }
  const buildSrc = readFileSync(MODULES[0], "utf8");
  assert.match(buildSrc, /shasum -a 256/, "hash path must use shasum -a 256");
  assert.match(buildSrc, /sha256sum/, "hash fallback must use sha256sum");
});


test("GOLDEN: image_hash_compute == sha256 over the byte-concatenation of its inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = run(dir, 'image_hash_compute a.txt b.txt');
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "hash formula drifted — this would force every user's images to rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GOLDEN: the sha256sum fallback (no shasum on PATH) hashes identically", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = run(dir, 'image_hash_compute a.txt b.txt', { withShasum: false });
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "fallback tool must produce the same digest (same byte stream)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_hash_compute with no inputs fails loudly instead of hashing stdin", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_hash_compute || echo "failed as expected"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /failed as expected/);
    assert.match(r.stderr, /at least one input file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("image_tag_from_runner extracts the pinned imageName", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(
      join(dir, "runner.mts"),
      'const sandbox = await docker({ imageName: "sandcastle:myrepo", mounts: [] });\n',
    );
    const r = run(dir, 'image_tag_from_runner runner.mts');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "sandcastle:myrepo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_tag_from_runner prints nothing when the runner pins no imageName (caller dies on empty)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "runner.mts"), 'const x = await docker({ mounts: [] });\n');
    const r = run(dir, 'IMG="$(image_tag_from_runner runner.mts)"; echo "got:[$IMG]"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /got:\[\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("image_up_to_date: fresh only when image exists AND hash file matches", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    let r = run(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /FRESH/);
    r = run(dir, 'if image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    r = run(dir, 'if image_up_to_date myimg nohashf abc123; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    r = run(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.match(r.stdout, /STALE/);
    assert.equal(calls(dir, "docker.log").length, 4, "each freshness check must inspect the image exactly once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_up_to_date works in the launchers' if/&& idiom under set -e", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    const script = 'REBUILD=0; if [[ $REBUILD -eq 0 ]] && image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi; echo "survived set -e"';
    const r = run(dir, script);
    assert.equal(r.status, 0, "a STALE verdict must not kill the launcher under set -e");
    assert.match(r.stdout, /STALE/);
    assert.match(r.stdout, /survived set -e/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("image_build passes --dockerfile + explicit --image-name for repo-root-context builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:foo .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build command");
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:foo/);
    assert.equal(calls(dir, "docker.log").length, 1, "exactly one post-build existence check");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build appends the IMAGE_BUILD_ARGS passthrough list verbatim (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'IMAGE_BUILD_ARGS="--build-arg X=1 --build-arg Y=hello world" image_build sandcastle:foo df');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.match(npx[0], /--dockerfile df --image-name sandcastle:foo --build-arg X=1 --build-arg Y=hello world$/,
      "IMAGE_BUILD_ARGS and any future caller must reach npx as an unquoted shlex list");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build without a Dockerfile argument uses the default .sandcastle/ context", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:bar');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.ok(!npx[0].includes("--dockerfile"), "no --dockerfile flag for the default context");
    assert.match(npx[0], /--image-name sandcastle:bar/, "the tag must ALWAYS be explicit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build dies when the built image is missing (tag went somewhere else)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build sandcastle:baz', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "missing image after build must be fatal");
    assert.match(r.stderr, /ERROR: built image sandcastle:baz not found/);
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself must still have run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


function idSequence(dir, ids) {
  writeFileSync(join(dir, "ids"), ids.join("\n") + "\n");
  return { DOCKER_INSPECT_IDFILE: join(dir, "ids") };
}

test("image_cache_defeat runs rmi -f then builder prune -f, tolerating both failing", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, "image_cache_defeat sandcastle:forced", { extraEnv: { DOCKER_RMI_EXIT: "1", DOCKER_PRUNE_EXIT: "1" } });
    assert.equal(r.status, 0, "both levers are best-effort — failure must not abort");
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker rmi -f sandcastle:forced",
      "docker builder prune -f",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: defeat precedes the build, ID change passes — call order pinned", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = run(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker image inspect --format {{.Id}} sandcastle:forced",
      "docker rmi -f sandcastle:forced",
      "docker builder prune -f",
      "docker image inspect sandcastle:forced",
      "docker image inspect --format {{.Id}} sandcastle:forced",
    ]);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build, through the shared sandcastle path");
    assert.match(npx[0], /--image-name sandcastle:forced/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced forwards the Dockerfile argument (AFK path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = run(dir, "image_build_forced sandcastle:afk .sandcastle/Dockerfile.afk", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced dies on an unchanged ID (cache replay) with the pinned-container remedy", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:same", "x", "sha256:same"]);
    const r = run(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 1, "a replay must not pass for a rebuild");
    assert.match(r.stderr, /replays cached layers/);
    assert.match(r.stderr, /sha256:same/);
    assert.match(r.stderr, /ancestor=sandcastle:forced/, "the remedy must name the exact inspect command");
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself still ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: first build (no pre-existing image) skips the ID comparison but still defeats the cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, "image_build_forced sandcastle:fresh", { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "image_build's existence check still dies on a missing image");
    assert.match(r.stderr, /not found/);
    assert.doesNotMatch(r.stderr, /replays cached layers/, "no pre-build image → no ID comparison to fail");
    const log = calls(dir, "docker.log");
    assert.ok(log.some((l) => l.startsWith("docker rmi -f sandcastle:fresh")), "defeat runs even when the tag is absent (a BuildKit store survives a manual rmi)");
    assert.ok(log.some((l) => l === "docker builder prune -f"));
    assert.equal(calls(dir, "npx.log").length, 1, "the build was still attempted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced dispatches: FORCE=1 → forced path; FORCE=0 → plain build", () => {
  let dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    let r = run(dir, 'image_build_maybe_forced sandcastle:m1 1', { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const forced = calls(dir, "docker.log");
    assert.ok(forced.some((l) => l === "docker rmi -f sandcastle:m1"), "forced path must rmi");
    assert.ok(forced.some((l) => l === "docker builder prune -f"), "forced path must prune");
    assert.equal(calls(dir, "npx.log").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build_maybe_forced sandcastle:m0 0');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), ["docker image inspect sandcastle:m0"]);
    assert.equal(calls(dir, "npx.log").length, 1);
    assert.match(calls(dir, "npx.log")[0], /--image-name sandcastle:m0/);
    assert.ok(!calls(dir, "npx.log")[0].includes("--dockerfile"), "no --dockerfile for the default context");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced forwards the Dockerfile argument on both paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_build_maybe_forced sandcastle:afk 0 .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    assert.match(calls(dir, "npx.log")[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("launchers delegate the hash write to image_ensure — no-op rebuilds never count fresh (ADR-0007)", () => {
  const lib = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "launcherlib.sh"), "utf8");
  assert.ok(lib.includes("image_ensure "), "launcherlib.sh must delegate the decision to image_ensure");
  assert.equal(lib.split("image_ensure ").length - 1, 2, "launcherlib.sh: exactly one decision call per image kind");
  assert.ok(!lib.includes("image_hash_write "), "launcherlib.sh: the hash write lives inside image_ensure, after the verified build (ADR-0007)");
  for (const tpl of ["bin/lib/tpl/tui.sh.tpl", "bin/lib/tpl/afk.sh.tpl"]) {
    const src = readFileSync(tpl, "utf8");
    assert.ok(src.includes("launcher_ensure_image "), `${tpl} must delegate via launcher_ensure_image`);
    assert.equal(src.split("launcher_ensure_image ").length - 1, 1, `${tpl}: exactly one decision call`);
    assert.ok(!src.includes("image_hash_write "), `${tpl}: the hash write lives inside image_ensure, after the verified build (ADR-0007)`);
  }
});


const BAKED = [
  "@shuhaowu/pi-tps-report",
  "pi-agentsmd",
  "pi-context-tools",
  "pi-web-access",
];

const DF_WITH_PKGS = 'FROM x\nRUN cd /home/agent && for p in "@a/scope" "pi-two" "pi-web-access"  ; do pi install "npm:$p" --no-approve || exit 1; done\n';
const DF_AFK = "FROM node:22-bookworm\n";

function writePkg(home, name, json) {
  mkdirSync(join(home, ".pi", "agent", "npm", "node_modules", name), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "npm", "node_modules", name, "package.json"), json);
}

test("pi_state_packages parses the rendered pi-install loop; empty for the package-less AFK Dockerfile", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const r = run(dir, 'pi_state_packages Dockerfile');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), ["@a/scope", "pi-two", "pi-web-access"]);
    const afk = run(dir, 'pi_state_packages Dockerfile.afk');
    assert.equal(afk.status, 0, afk.stderr);
    assert.equal(afk.stdout, "", "the AFK image bakes no pi-packages — the manifest scopes itself to pi-core");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_packages parses the committed template's render — template drift must surface here", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const df = resolve(import.meta.dirname, "..", ".sandcastle", "Dockerfile");
  const tpl = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "Dockerfile.tpl");
  const rendered = join(dir, "rendered-from-tpl");
  const synList = BAKED.map((p) => `"${p}@9.9.9"`).join(" ") + " ";
  const rr = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "render.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "pimirror.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "seamcontract.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "imagebuild.sh"))}`,
      `render_template ${JSON.stringify(rendered)} ${JSON.stringify(tpl)} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "gitleaks.tpl"))})" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "piwork.sh.tpl"))})" "NPM_EXTENSIONS=${synList}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "PROVIDER_KEY_NAMES=GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY"  $(seam_dockerfile_render_values)`,
      `pimirror_stamp_append ${JSON.stringify(rendered)} Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(rr.status, 0, `template render failed: ${rr.stderr}`);
  try {
    const r = run(dir, `pi_state_packages '${rendered}'`);
    assert.equal(r.status, 0, r.stderr);
    const names = r.stdout.trim().split("\n").map((t) => {
      assert.match(t, /^[@A-Za-z0-9/._-]+(@[0-9][0-9A-Za-z.+-]*)?$/, `unexpected install token: ${t}`);
      return t.replace(/@[0-9][0-9A-Za-z.+-]*$/, "");
    });
    assert.deepEqual(
      names,
      BAKED,
      "the parse is pinned to the committed template's render — if the template's pi-install line shape changes, this test is the tripwire (else drift detection goes silently blind)",
    );
    if (existsSync(df)) {
      const lr = run(dir, `pi_state_packages '${df}'`);
      assert.equal(lr.status, 0, lr.stderr);
      const live = lr.stdout.trim().split("\n").map((t) => t.replace(/@[0-9][0-9A-Za-z.+-]*$/, ""));
      assert.deepEqual(live, BAKED, "the provisioned Dockerfile's package list diverged from the template");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest: pi-core version + per-package versions (pretty and compact package.json, absent fallbacks)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}');
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope absent",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest degrades, never fails: no pi on PATH → pi-core absent; empty package list → pi-core line only", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const noPi = run(dir, 'pi_state_manifest Dockerfile.afk', { extraEnv: { PI_FAIL: "1" } });
    assert.equal(noPi.status, 0, noPi.stderr);
    assert.equal(noPi.stdout, "pi-core absent\n", "a host without pi yields a stable manifest that differs only when pi appears");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DF_WITH_PINNED_PKGS = (list) => `FROM x\nRUN cd /home/agent && for p in ${list} ; do pi install "npm:\$p" --no-approve || exit 1; done\n`;

test("pi_state_manifest resolves the PINNED tokens (the rendered norm) — version stripped before the host lookup, bare name recorded (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    writePkg(home, "@a/scope", '{"name":"@a/scope","version":"1.0.4"}');
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}');
    const listArg = `'"@a/scope" "pi-two" "pi-web-access" '`;
    const list = run(dir, `pimirror_decorate_list ${listArg}`, { extraEnv: { HOME: home } });
    assert.equal(list.status, 0, list.stderr);
    const pinned = list.stdout.replace(/\n$/, "");
    assert.equal(pinned, '"@a/scope@1.0.4" "pi-two@2.0.1" "pi-web-access@1.4.2" ', "the decorate path pins all three from the host installs (scope's leading @ survives)");
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS(pinned));
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope 1.0.4",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
      "pinned tokens must resolve to the host's installed versions under their BARE names — node_modules/<name@version> never exists, so the manifest recorded `absent` forever (#232)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest's version column is the HOST's install keyed by the bare name — never the pin text, never 'absent' while an install exists (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const home = join(dir, "home");
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS('"pi-two@2.0.1" "pi-gone@9.9.9" '));
    writePkg(home, "pi-two", '{"name":"pi-two","version":"2.0.9"}');
    const r = run(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      ["pi-core 1.2.3", "pkg pi-two 2.0.9", "pkg pi-gone absent"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_fresh / pi_state_write round-trip; a missing state file is NEVER fresh; set -e-safe in conditions", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = run(dir, 'pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.stdout.trim(), "NOT-FRESH", "missing state file → unknown baked state → forced rebuild (pre-#153 images refresh on first launch)");
    r = run(dir, 'pi_state_write .state "m1" && pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "FRESH");
    r = run(dir, 'pi_state_fresh .state "m2" && echo FRESH || echo NOT-FRESH; echo survived');
    assert.equal(r.stdout.trim(), "NOT-FRESH\nsurvived", "condition-context contract, like image_up_to_date");
    assert.equal(readFileSync(join(dir, ".state"), "utf8"), "m1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_diff renders the drift and never fails (diff's differences-exit is swallowed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = run(dir, 'pi_state_write .state "pi-core 1.2.3" && pi_state_diff .state "pi-core 9.9.9"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "old state on the left");
    assert.match(r.stdout, /pi-core 9\.9\.9/, "host state on the right");
    r = run(dir, 'pi_state_diff .missing "pi-core 1.2.3"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "missing state file → show the full manifest (first launch after the gate shipped)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283: image_ensure owns the build-if-needed decision — hash gate, pi drift, build, smoke, then state writes", () => {
  const lib = readFileSync(LIB, "utf8");
  assert.ok(/image_hash_compute "\$df".*\n.*cannot decide rebuild freshness/.test(lib), "a hash-compute failure must die loudly");
  const body = lib.slice(lib.indexOf("image_ensure() {"), lib.indexOf("image_ensure_skip_build() {", lib.indexOf("image_ensure() {")));
  assert.ok(lib.includes('image_up_to_date "$img" "$hashf" "$h"'), "the hash gate must compare against the caller's hash file");
  assert.ok(/pi_state_fresh "\$pistate" "\$manifest" \|\| drifted=1/.test(body), "pi drift must be detected beside the hash gate (ADR-0011), never folded into it");
  assert.ok(body.includes('local builddf="${7-$2}"'), "the build dockerfile defaults to the hashed one, and the no-colon expansion keeps an explicitly EMPTY 7th arg empty (the interactive slice's default-context sentinel)");
  assert.ok(body.includes('image_build_maybe_forced "$img" "$force" "$builddf"'), "the build must go through the forced/plain dispatcher with the build dockerfile passed through");
  const buildAt = body.indexOf("image_build_maybe_forced");
  const hashWriteAt = body.indexOf('image_hash_write "$hashf"');
  const stateWriteAt = body.indexOf('pi_state_write "$pistate"');
  assert.ok(buildAt < hashWriteAt && hashWriteAt < stateWriteAt,
    "ADR-0007: the hash must be written after a verified build, and the pi-state manifest written last");
  const smokeSrc = readFileSync(MODULES[1], "utf8");
  assert.ok(smokeSrc.includes('declare -F "$IMAGE_SMOKE"'), "an unknown IMAGE_SMOKE battery must be refused, not silently skipped");
  assert.ok(/force=1/.test(body), "pi-state drift must force the cache-defeating path (a cached replay would keep the frozen install layer)");
});

test("#283: the four call sites delegate the decision to image_ensure with their own image shape", () => {
  const read = (p) => readFileSync(resolve(import.meta.dirname, "..", p), "utf8");
  assert.match(read("bin/lib/launcherlib.sh"),
    /image_ensure "\$IMG" "\$df" "\$epi" "\$hashf" "\$pistate" "\$REBUILD" ""/,
    "the interactive preflight must delegate verbatim, with an EMPTY build dockerfile — the default .sandcastle/ context the rendered Dockerfile's COPY paths are written for");
  assert.match(read("bin/lib/launcherlib.sh"),
    /IMAGE_SMOKE=image_smoke_afk image_ensure "\$IMG" "\$df" "\$epi" "\$hashf" "\$pistate" "\$REBUILD"/,
    "the AFK preflight must delegate and pick the shared credential-matrix smoke battery");
  for (const tpl of ["bin/lib/tpl/tui.sh.tpl", "bin/lib/tpl/afk.sh.tpl"]) {
    const src = read(tpl);
    assert.equal((src.match(/launcher_ensure_image /g) || []).length, 1, `${tpl} delegates the image decision exactly once`);
    assert.ok(!src.includes("image_hash_write"), `${tpl} must not write the hash itself (ADR-0007)`);
  }
  assert.match(read("bin/lib/interactivebuild.sh"),
    /IMAGE_SMOKE=smoke_interactive image_ensure "\$IMAGE" "\$DF" \.sandcastle\/entrypoint\.sh \.sandcastle\/\.image-build-hash \.sandcastle\/\.pi-state 0 ""/,
    "the installer must delegate (its probe battery rides IMAGE_SMOKE) with the same empty build dockerfile as the launcher");
  assert.match(read("bin/lib/afkslicelib/renderbuild.sh"),
    /IMAGE_SMOKE=image_smoke_afk image_ensure "\$IMAGE_AFK" "\$AFK_DF" \.sandcastle\/entrypoint\.sh "\$HASH_FILE_AFK" "\$PISTATE_AFK" 0/,
    "the AFK slice must delegate with the same state files as the launcher");
  assert.ok(!read("bin/lib/tpl/afk.sh.tpl").includes("image_build_maybe_forced"),
    "no call site may keep its own decision copy — the dispatcher is reached only through image_ensure");
  assert.ok(!read("bin/lib/afkslicelib/renderbuild.sh").includes("image_build_maybe_forced"),
    "no call site may keep its own decision copy — the dispatcher is reached only through image_ensure");
});

test("#283 image_ensure: a fresh image with a matching hash and manifest skips the build and runs nothing but the freshness probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = run(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /is up to date — skipping build/);
    assert.deepEqual(npxCalls(dir), [], "a fresh image must not rebuild");
    assert.deepEqual(dockerCalls(dir), ["docker image inspect img"], "exactly one freshness probe");
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), ensureHash(dir) + "\n");
    assert.equal(readFileSync(join(dir, "pistate"), "utf8"), "pi-core 1.2.3\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a stale hash builds, runs the smoke battery, then writes hash + pi-state", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = run(dir, [
      'SMOKE_LOG="$PWD/smoke.log"',
      'smoke_probe() { printf \'%s\\n\' "$1" >> "$SMOKE_LOG"; }',
      'IMAGE_SMOKE=smoke_probe image_ensure img df epi hashf pistate 0',
    ].join("\n"));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Building image img \(dockerfile: df\)…/);
    assert.deepEqual(npxCalls(dir), ["npx --yes @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"],
      "the stale path must rebuild with the caller's dockerfile");
    assert.deepEqual(dockerCalls(dir), ["docker image inspect img", "docker image inspect img"],
      "freshness probe, then the build's existence check — no rmi/prune on the plain path");
    assert.equal(readFileSync(join(dir, "smoke.log"), "utf8"), "img\n", "the smoke battery must run against the built image, before the state writes");
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), ensureHash(dir) + "\n", "the hash must be committed after the verified build");
    assert.equal(readFileSync(join(dir, "pistate"), "utf8"), "pi-core 1.2.3\n", "the pi-state manifest must be committed after the build");
    assert.match(r.stdout, /wrote hashf \+ pistate \(next run skips the build\)\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: an explicitly EMPTY build dockerfile keeps the default .sandcastle/ context (the interactive slice's shape)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = run(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0 ""');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(npxCalls(dir), ["npx --yes @ai-hero/sandcastle docker build-image --image-name img"],
      "no --dockerfile: the CLI builds <cwd>/.sandcastle as the context — the rendered interactive Dockerfile's COPY paths (entrypoint.sh, .pi/) are .sandcastle-relative");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a drifted pi manifest forces the cache-defeating rebuild beside an unchanged hash", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 0.0.0\n");
    const r = run(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Host pi state changed since the last build — forcing a cache-defeating rebuild \(#153\):/);
    assert.match(r.stdout, /< pi-core 0\.0\.0/, "the drift render must show the old state");
    assert.match(r.stdout, /> pi-core 1\.2\.3/, "the drift render must show the new state");
    assert.deepEqual(npxCalls(dir), ["npx --yes @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"], "drift must rebuild despite the matching hash");
    const dc = dockerCalls(dir);
    assert.ok(dc.length >= 4, "freshness probe + old-ID check + existence check + new-ID check = forced path");
    assert.ok(dc[1].includes("--format"), "the forced path must compare image IDs");
    assert.ok(dc.some((c) => c.includes("rmi -f")), "the forced path must cache-defeat");
    assert.ok(dc.some((c) => c.includes("builder prune")), "the forced path must prune the builder cache");
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), ensureHash(dir) + "\n");
    assert.equal(readFileSync(join(dir, "pistate"), "utf8"), "pi-core 1.2.3\n", "the manifest must be re-committed post-rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: REBUILD=1 forces the cache-defeating rebuild even when everything is fresh", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const idfile = join(dir, "ids");
    writeFileSync(idfile, "sha256:old\nsha256:seed\nsha256:new\n");
    const r = run(dir, 'image_ensure img df epi hashf pistate 1', { extraEnv: { DOCKER_INSPECT_IDFILE: idfile } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(npxCalls(dir).length, 1, "must rebuild");
    const dc = dockerCalls(dir);
    assert.ok(dc[0].includes("--format"), "the forced path must compare image IDs (old vs new) — no freshness probe precedes it on REBUILD=1");
    assert.ok(dc.some((c) => c.includes("rmi -f")) && dc.some((c) => c.includes("builder prune")), "must cache-defeat");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: the forced rebuild dies when the image ID is unchanged (cached-layer replay)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const idfile = join(dir, "ids");
    writeFileSync(idfile, "sha256:same\nsha256:seed\nsha256:same\n");
    const r = run(dir, 'image_ensure img df epi hashf pistate 1', { extraEnv: { DOCKER_INSPECT_IDFILE: idfile } });
    assert.equal(r.status, 1, "the cache-defeat failure must be the exit");
    assert.match(r.stderr, /--rebuild replays cached layers/);
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), "stale\n", "no state may be committed on a failed forced rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a failed smoke battery blocks the hash/state commit — the next run retries", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = run(dir, [
      'smoke_fail() { printf \'battery failed for %s\\n\' "$1" >&2; return 1; }',
      'IMAGE_SMOKE=smoke_fail image_ensure img df epi hashf pistate 0',
    ].join("\n"));
    assert.equal(r.status, 1, "the battery's failure must be the exit");
    assert.match(r.stderr, /battery failed for img/);
    assert.equal(npxCalls(dir).length, 1, "the build itself happened");
    assert.ok(!existsSync(join(dir, "hashf")), "no hash may be written past a failed smoke battery");
    assert.ok(!existsSync(join(dir, "pistate")), "no pi-state may be written past a failed smoke battery");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: an unknown IMAGE_SMOKE battery is an error, not a silent skip", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = run(dir, 'IMAGE_SMOKE=smoke_missing image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /IMAGE_SMOKE names no smoke battery: smoke_missing/);
    assert.ok(!existsSync(join(dir, "hashf")), "no state may be committed past a refused battery");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: no IMAGE_SMOKE runs no battery; empty pi-state skips the manifest machinery", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = run(dir, 'image_ensure img df "" hashf "" 0');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(npxCalls(dir), ["npx --yes @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"], "no hash file yet -> build");
    assert.match(r.stdout, /wrote hashf \(next run skips the build\)\./, "no pi-state machinery runs when pi-state is empty");
    assert.ok(!existsSync(join(dir, "pistate")), "an empty pi-state must write no manifest file");
    const r2 = run(dir, 'image_ensure img df "" hashf "" 0');
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /is up to date — skipping build/);
    assert.equal(npxCalls(dir).length, 1, "the second run must skip on the committed hash alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a hash-compute failure dies loudly before touching docker", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = run(dir, 'image_ensure img missing-df "" hashf "" 0');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /image hash compute failed/);
    assert.deepEqual(dockerCalls(dir), [], "no docker call may precede the hash");
    assert.deepEqual(npxCalls(dir), [], "no build may precede the hash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#153: the pi-state files are launch-side state — never a hash input, never an image input (ADR-0007 preserved)", () => {
  const buildSrc = readFileSync(MODULES[0], "utf8");
  const computeBody = buildSrc.slice(buildSrc.indexOf("image_hash_compute()"), buildSrc.indexOf("image_up_to_date()"));
  assert.ok(!computeBody.includes("pi-state"), "the hash formula must not cover the pi-state files (the hash keeps matching what older provisions hashed)");
  for (const [f, lines] of [
    [".dockerignore", [".sandcastle/.pi-state", ".sandcastle/.pi-state-afk"]],
    [".sandcastle/.dockerignore", [".pi-state", ".pi-state-afk"]],
    [".sandcastle/.gitignore", [".pi-state", ".pi-state-afk"]],
  ]) {
    const have = readFileSync(f, "utf8").split("\n");
    for (const want of lines) {
      assert.ok(have.includes(want), `${f} must ignore ${want} (machine-local build state — regenerated, never a git/context object)`);
    }
  }
});


test("image_hash_write commits the hash on its own line", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = run(dir, 'image_hash_write hashf abc123');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), "abc123\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
