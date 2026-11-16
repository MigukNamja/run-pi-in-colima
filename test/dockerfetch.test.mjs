import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const TPL_DIR = join(repoRoot, "bin", "lib", "tpl");
const TPL = join(TPL_DIR, "Dockerfile.tpl");
const TPL_AFK = join(TPL_DIR, "Dockerfile.afk.tpl");
const HELPER_TPL = join(TPL_DIR, "ghfetch.sh.tpl");
const RENDER = join(repoRoot, "bin", "lib", "render.sh");
const IMAGEBUILD = join(repoRoot, "bin", "lib", "imagebuild.sh");
const SEAM = join(repoRoot, "bin", "lib", "seamcontract.sh");
const GITLEAKS_VERSION = "8.30.1";

const FD_PIN_AARCH64 = "d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4";
const FD_PIN_X86_64 = "761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7";
const GL_PIN_AARCH64 = "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080";
const GL_PIN_X86_64 = "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb";
const GHFETCH_REDIRECT = '> /usr/local/bin/ghfetch; \\';

const STUB_CURL = `#!/bin/sh
set -u
log="$GHFETCH_CURL_LOG"; state="$GHFETCH_STUB_STATE"; payloads="$GHFETCH_STUB_PAYLOADS"
dest=""; hdr=""; url=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-o" ]; then dest="$a"; fi
  if [ "$prev" = "-H" ]; then hdr="$a"; fi
  prev="$a"
done
for a in "$@"; do url="$a"; done
printf '%s\\n' "$url" >> "$log"
if [ -n "$hdr" ]; then printf 'header %s\\n' "$hdr" >> "$log"; fi
serve() {
  if [ -n "$dest" ]; then
    cat "$1" > "$dest"
  else
    cat "$1"
  fi
}
fail_direct() {
  if [ -n "$dest" ]; then printf 'partial' > "$dest"; fi
  exit 22
}
case "$url" in
  https://api.github.com/repos/*)
    if [ "\${STUB_API_DEAD:-0}" = "1" ]; then exit 22; fi
    case "$url" in
      */releases/tags/*)
        [ -f "$state/release.json" ] || exit 22
        serve "$state/release.json"
        exit 0
        ;;
      */releases/assets/*)
        id="\${url##*/}"
        f="$payloads/asset-$id"
        [ -f "$f" ] || exit 22
        serve "$f"
        exit 0
        ;;
      *)
        exit 22
        ;;
    esac
    ;;
  https://github.com/*)
    cf="$state/direct-count"
    n="$(cat "$cf" 2>/dev/null || printf '0')"
    n=$((n + 1))
    printf '%s\\n' "$n" > "$cf"
    if [ "\${STUB_DIRECT_DEAD:-0}" = "1" ]; then fail_direct; fi
    fails="\${STUB_DIRECT_FAILS:-0}"
    if [ "$n" -le "$fails" ]; then fail_direct; fi
    f="$payloads/\$(basename "$url")"
    [ -f "$f" ] || exit 22
    serve "$f"
    exit 0
    ;;
  *)
    exit 22
    ;;
esac
`;

const SHA256SUM_SHIM = `#!/bin/sh
set -u
target=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-c" ]; then target="$a"; fi
  prev="$a"
done
if [ -z "$target" ]; then
  printf "sha256sum shim: only -c <file|-> is supported\\n" >&2
  exit 2
fi
status=0
check() {
  want="$1"; path="$2"
  got="$(shasum -a 256 "$path" | cut -d" " -f1)"
  if [ "$want" = "$got" ]; then
    printf "%s: OK\\n" "$path"
  else
    printf "%s: FAILED\\n" "$path" >&2
    printf "sha256sum: WARNING: 1 computed checksum did NOT match\\n" >&2
    status=1
  fi
}
if [ "$target" = "-" ]; then
  while read -r want path; do
    [ -n "$want" ] || continue
    check "$want" "$path"
  done
else
  while read -r want path; do
    [ -n "$want" ] || continue
    check "$want" "$path"
  done < "$target"
fi
exit "$status"
`;

function renderDockerfile(tpl) {
  const dir = mkdtempSync(join(tmpdir(), "dockerfetch-render-"));
  const dst = join(dir, "Dockerfile");
  try {
    const r = spawnSync("bash", ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(RENDER)}`,
      `source ${JSON.stringify(IMAGEBUILD)}`,
      `source ${JSON.stringify(SEAM)}`,
      `render_template ${JSON.stringify(dst)} ${JSON.stringify(tpl)}  "GITLEAKS_RUN=$(cat ${JSON.stringify(join(TPL_DIR, "gitleaks.tpl"))})" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(HELPER_TPL)})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(join(TPL_DIR, "piwork.sh.tpl"))})" "NPM_EXTENSIONS=\\"synthetic-pkg@1.0.0\\" " "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "PROVIDER_KEY_NAMES=GREENPT_API_KEY" "FRONTEND_BAKE=$(frontend_bake_stage)" $(seam_dockerfile_render_values)`,
    ].join("\n")], { encoding: "utf8" });
    assert.equal(r.status, 0, `render of ${tpl} failed: ${r.stderr}`);
    return readFileSync(dst, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const renderedTui = () => renderDockerfile(TPL);
const renderedAfk = () => renderDockerfile(TPL_AFK);

function extractHelper() {
  return readFileSync(HELPER_TPL, "utf8");
}

function bakedHelper(text) {
  const lines = text.split("\n");
  const anchor = lines.findIndex((l) => l.includes(GHFETCH_REDIRECT));
  assert.ok(anchor !== -1, "the ghfetch printf redirect is missing from the rendered Dockerfile");
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].trim() === "printf '%s\\n' \\") { start = i; break; }
    if (lines[i].startsWith("RUN ")) break;
  }
  assert.ok(start !== -1 && start < anchor, "the ghfetch printf block must sit inside its RUN step");
  const args = [];
  for (const raw of lines.slice(start + 1, anchor)) {
    const s = raw.trim();
    assert.ok(s.endsWith(" \\"), `printf arg line lacks its continuation: ${raw}`);
    const tok = s.slice(0, -1).trim();
    assert.ok(tok.startsWith("'") && tok.endsWith("'"), `printf arg is not a single-quoted token: ${raw}`);
    assert.ok(!tok.slice(1, -1).includes("'"), `token carries an inner single quote — the helper must stay single-quote free: ${raw}`);
    args.push(tok.slice(1, -1));
  }
  return args.join("\n") + "\n";
}

function stepStartingAt(lines, anchor) {
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].startsWith("RUN ")) { start = i; break; }
  }
  assert.ok(start !== -1 && start < anchor, "the fragment must live inside a RUN step");
  let end = start;
  while (end + 1 < lines.length && lines[end].endsWith(" \\")) end++;
  return lines.slice(start, end + 1).map((l) => (l.startsWith("RUN ") ? l.slice(4) : l)).join("\n");
}

function extractStep() {
  const lines = renderedTui().split("\n");
  const anchor = lines.findIndex((l) => l.includes("FD_SHA256="));
  assert.ok(anchor !== -1, "the tool-baking step (FD_SHA256 pins) is missing from Dockerfile.tpl");
  return stepStartingAt(lines, anchor);
}

function extractGitleaksStep(text = renderedTui()) {
  const lines = text.split("\n");
  const anchor = lines.findIndex((l) => l.includes(`GL_VERSION=${GITLEAKS_VERSION}`));
  assert.ok(anchor !== -1, "the gitleaks step (GL_VERSION pin) is missing from the Dockerfile");
  return stepStartingAt(lines, anchor);
}

function specializeStep(stage, { fdPin = null } = {}) {
  let frag = extractStep();
  frag = frag.replace("BIN=/home/agent/.pi/agent/bin", () => `BIN=${join(stage, "bin")}`);
  frag = frag.replace("STAGE=/tmp", () => `STAGE=${stage}`);
  frag = frag.replaceAll("/usr/local/bin/", () => `${join(stage, "bin")}/`);
  if (fdPin) {
    frag = frag.replace(FD_PIN_AARCH64, () => fdPin).replace(FD_PIN_X86_64, () => fdPin);
  }
  return `mkdir -p ${JSON.stringify(join(stage, "bin"))}\n${frag}`;
}

function specializeGitleaks(stage, { pin = null, text = renderedTui() } = {}) {
  let frag = extractGitleaksStep(text);
  frag = frag.replaceAll("/tmp/", () => `${join(stage, "tmp")}/`);
  frag = frag.replaceAll("-C /tmp ", () => `-C ${join(stage, "tmp")} `);
  frag = frag.replaceAll("/usr/local/bin/", () => `${join(stage, "bin")}/`);
  if (pin) {
    frag = frag.replace(GL_PIN_AARCH64, () => pin).replace(GL_PIN_X86_64, () => pin);
  }
  return `mkdir -p ${JSON.stringify(join(stage, "bin"))} ${JSON.stringify(join(stage, "tmp"))}\n${frag}`;
}

function hostArch() {
  const m = spawnSync("uname", ["-m"], { encoding: "utf8" }).stdout.trim();
  assert.ok(m === "x86_64" || m === "aarch64" || m === "arm64", `unsupported host arch for the ghfetch suite: ${m}`);
  return m === "x86_64" ? "x86_64" : "aarch64";
}

function hasRealSha256sum() {
  return spawnSync("sha256sum", ["--version"], { encoding: "utf8" }).status === 0;
}

const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

function writeStubs(stubBin) {
  const stubs = [
    ["curl", STUB_CURL],
    ["sleep", "#!/bin/sh\nexit 0\n"],
    ["uname", '#!/bin/sh\nif [ -n "${STUB_UNAME_ARCH:-}" ]; then printf \'%s\\n\' "$STUB_UNAME_ARCH"; exit 0; fi\nexec /usr/bin/uname "$@"\n'],
  ];
  if (!hasRealSha256sum()) stubs.push(["sha256sum", SHA256SUM_SHIM]);
  stubs.forEach(([name, body]) => {
    writeFileSync(join(stubBin, name), body);
    chmodSync(join(stubBin, name), 0o755);
  });
}

function writeStageHelper(stage) {
  mkdirSync(join(stage, "bin"), { recursive: true });
  writeFileSync(join(stage, "bin", "ghfetch"), extractHelper());
  chmodSync(join(stage, "bin", "ghfetch"), 0o755);
}

function buildTarball(dir, payloads, inner, file, content) {
  const b = join(dir, "tarbuild", inner);
  mkdirSync(b, { recursive: true });
  writeFileSync(join(b, file), content);
  const out = join(payloads, `${inner}.tar.gz`);
  const r = spawnSync("tar", ["czf", out, "-C", join(dir, "tarbuild"), inner]);
  assert.equal(r.status, 0, `tar czf ${inner} failed: ${r.stderr}`);
  return out;
}

function buildGitleaksTarball(dir, payloads, arch, gitleaksVersion) {
  const glDir = join(dir, "tarbuild", "gitleaks-flat");
  mkdirSync(glDir, { recursive: true });
  writeFileSync(join(glDir, "gitleaks"), `#!/bin/sh\nprintf '%s\\n' '${gitleaksVersion}'\n`);
  const glAsset = `gitleaks_${GITLEAKS_VERSION}_linux_${arch === "x86_64" ? "x64" : "arm64"}.tar.gz`;
  const glTar = join(payloads, glAsset);
  const glTarR = spawnSync("tar", ["czf", glTar, "-C", glDir, "gitleaks"]);
  assert.equal(glTarR.status, 0, `tar czf ${glAsset} failed: ${glTarR.stderr}`);
  return { glAsset, glTar };
}

function writeShaFiles(payloads, arch, { rgSha, uvSha, rgTar, uvTar }) {
  const rgShaName = `ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const uvShaName = `uv-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const zero = "0".repeat(64);
  writeFileSync(join(payloads, rgShaName), `${rgSha === "honest" ? sha256(rgTar) : zero}  ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz\n`);
  writeFileSync(join(payloads, uvShaName), `${uvSha === "honest" ? sha256(uvTar) : zero}  uv-${arch}-unknown-linux-musl.tar.gz\n`);
  return { rgShaFile: join(payloads, rgShaName), uvShaFile: join(payloads, uvShaName) };
}

function registerAssets(payloads, specs) {
  const assets = [];
  specs.forEach(([name, file]) => {
    const id = 101 + assets.length;
    assets.push({ name, id });
    cpSync(file, join(payloads, `asset-${id}`));
  });
  return assets;
}

function fixtureRunner(dir, stubBin, payloads, log) {
  const run = (frag, env = {}) => {
    writeFileSync(log, "");
    const fragPath = join(dir, "step.sh");
    writeFileSync(fragPath, frag);
    const r = spawnSync("sh", [fragPath], {
      cwd: dir,
      encoding: "utf8",
      timeout: 120000,
      env: {
        PATH: `${stubBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GHFETCH_CURL_LOG: log,
        GHFETCH_STUB_STATE: dir,
        GHFETCH_STUB_PAYLOADS: payloads,
        ...env,
      },
    });
    return { r, lines: () => readFileSync(log, "utf8").split("\n").filter(Boolean) };
  };
  const runHelper = (args, env = {}) => {
    const helperPath = join(dir, "ghfetch.sh");
    writeFileSync(helperPath, extractHelper());
    chmodSync(helperPath, 0o755);
    return spawnSync("sh", [helperPath, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 120000,
      env: {
        PATH: `${stubBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        GHFETCH_CURL_LOG: log,
        GHFETCH_STUB_STATE: dir,
        GHFETCH_STUB_PAYLOADS: payloads,
        ...env,
      },
    });
  };
  return { run, runHelper };
}

function makeFixture(t, { rgSha = "honest", uvSha = "honest", gitleaksVersion = "v8.30.1" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dockerfetch-"));
  const stage = join(dir, "stage");
  const payloads = join(dir, "payloads");
  const stubBin = join(dir, "stub");
  mkdirSync(stage, { recursive: true });
  mkdirSync(payloads, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeStubs(stubBin);
  writeStageHelper(stage);

  const arch = hostArch();
  const fdTar = buildTarball(dir, payloads, `fd-v10.5.0-${arch}-unknown-linux-musl`, "fd", "#!/bin/sh\necho fd-test-binary\n");
  const rgTar = buildTarball(dir, payloads, `ripgrep-15.2.0-${arch}-unknown-linux-musl`, "rg", "#!/bin/sh\necho rg-test-binary\n");
  const uvTar = buildTarball(dir, payloads, `uv-${arch}-unknown-linux-musl`, "uv", "#!/bin/sh\necho uv-test-binary\n");
  const { glAsset, glTar } = buildGitleaksTarball(dir, payloads, arch, gitleaksVersion);
  const { rgShaFile, uvShaFile } = writeShaFiles(payloads, arch, { rgSha, uvSha, rgTar, uvTar });

  const assets = registerAssets(payloads, [
    [`fd-v10.5.0-${arch}-unknown-linux-musl.tar.gz`, fdTar],
    [`ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz`, rgTar],
    [`ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz.sha256`, rgShaFile],
    [`uv-${arch}-unknown-linux-musl.tar.gz`, uvTar],
    [`uv-${arch}-unknown-linux-musl.tar.gz.sha256`, uvShaFile],
    [glAsset, glTar],
  ]);
  writeFileSync(join(dir, "release.json"), JSON.stringify({ assets }));

  const log = join(dir, "curl.log");
  const { run, runHelper } = fixtureRunner(dir, stubBin, payloads, log);
  return { dir, stage, payloads, stubBin, bin: join(stage, "bin"), log, arch, tarballs: { fd: fdTar, rg: rgTar, uv: uvTar, gitleaks: glTar }, run, runHelper };
}

function assertInstalls(fx, which) {
  for (const tool of which) {
    assert.ok(existsSync(join(fx.bin, tool)), `BIN/${tool} must be installed`);
  }
  if (which.includes("uv")) {
    const uvx = join(fx.bin, "uvx");
    assert.ok(existsSync(uvx), "BIN/uvx must be symlinked");
    assert.equal(readlinkSync(uvx), "uv");
  }
  const r = spawnSync("sh", ["-c", which.map((tool) => `"${join(fx.bin, tool)}" || exit 1`).join("\n")], { encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, `every installed tool must be executable: ${r.stderr}`);
  for (const tool of which) {
    assert.match(r.stdout, new RegExp(`${tool}-test-binary`), `BIN/${tool} must be the served payload's bytes`);
  }
}

function assertParsedAsPosixSh(t, text, name) {
  const tmp = mkdtempSync(join(tmpdir(), "dockerfetch-syntax-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const path = join(tmp, name);
  writeFileSync(path, text);
  const chk = spawnSync("sh", ["-n", path], { encoding: "utf8" });
  assert.equal(chk.status, 0, `sh -n rejected the extracted ${name}:\n${chk.stderr}`);
  const dash = spawnSync("dash", ["-n", path], { encoding: "utf8" });
  if (dash.status !== null) {
    assert.equal(dash.status, 0, `dash -n rejected the extracted ${name}:\n${dash.stderr}`);
  }
}

test("the baked ghfetch helper extracts cleanly and parses under sh (dash, not bash)", (t) => {
  const helper = extractHelper();
  assert.match(helper, /^#!\/bin\/sh\n/, "the helper must be a POSIX /bin/sh script");
  assert.doesNotMatch(helper, /\[\[/, "no [[ — the image shell is dash");
  assert.doesNotMatch(helper, /\blocal\b/, "no local — dash has none");
  assert.doesNotMatch(helper, /\bfunction\s/, "no function keyword — POSIX only");
  assert.doesNotMatch(helper, /\bdeclare\b/, "no declare — POSIX only");
  assertParsedAsPosixSh(t, helper, "ghfetch.sh");
});

test("the tool-baking step extracts as one runnable fragment and parses under sh", (t) => {
  const frag = extractStep();
  assert.match(frag, /^set -e;/, "the fragment must keep the step's set -e");
  assertParsedAsPosixSh(t, frag, "toolstep.sh");
});

test("the direct URL is primary with a bounded 6-attempt loop and 5s sleeps", () => {
  const helper = extractHelper();
  assert.match(helper, /\[ "\$i" -lt 6 \] \|\| break/, "the direct retry loop must be bounded at 6 attempts");
  assert.match(helper, /sleep 5/, "the retry loop must sleep 5s between attempts");
  assert.match(helper, /curl -fsSL -o "\$DEST" "\$DIRECT"/, "the direct URL must be the first path tried");
  const tagLookups = helper.match(/curl -fsSL "\$API_TAG"/g) ?? [];
  assert.equal(tagLookups.length, 1, "exactly one tag-lookup request — api.github.com must never sit in a retry loop");
  const assetFetches = helper.match(/releases\/assets\/\$API_ID"/g) ?? [];
  assert.equal(assetFetches.length, 1, "exactly one asset request per fallback");
  assert.match(helper, /-H "Accept: application\/octet-stream"/, "the asset fetch must carry the octet-stream Accept header");
  assert.match(helper, /--arg name "\$ASSET"/, "the asset must be resolved by name, never a hard-coded id");
  assert.match(helper, /select\(\.name == \\\$name\)/, "the jq filter must select the asset by name");
  assert.match(helper, /api\.github\.com\/repos\/\$REPO\/releases\/tags\/\$TAG/, "the fallback resolves by tag");
});

test("fd carries the triaged per-arch digest pins, passed to the helper's verification arg", () => {
  const frag = extractStep();
  assert.match(frag, /x86_64\) FD_SHA256=761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7 ;;/);
  assert.match(frag, /aarch64\) FD_SHA256=d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4 ;;/);
  assert.match(frag, /\[ -n "\$FD_SHA256" \] \|\| /, "a missing pin must fail the build, never skip verification");
  assert.match(frag, /ghfetch sharkdp\/fd v10\.5\.0 "[^"]+" "[^"]+" "\$FD_SHA256";/, "the fd pin must reach the helper's sha256 argument");
});

test("ripgrep/uv checksums verify as standalone set -e statements — the AND-OR-list bug stays dead", () => {
  const frag = extractStep();
  assert.match(frag, /^\s*\( cd "\$STAGE" && sha256sum -c rg\.sha256 \);(?: \\)?$/m, "rg verification must be its own statement");
  assert.match(frag, /^\s*\( cd "\$STAGE" && sha256sum -c uv\.sha256 \);(?: \\)?$/m, "uv verification must be its own statement");
  assert.doesNotMatch(frag, /&& cd \/home\/agent/, "the old AND-OR-chained form cannot fail the build under set -e");
  assert.doesNotMatch(frag, /cd \/tmp && sha256sum/, "the old AND-OR-chained form cannot fail the build under set -e");
});

test("a 5xx flap on the direct URL is retried and rides out with NO api.github.com request", (t) => {
  const fx = makeFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_FAILS: "2" });
  assert.equal(r.status, 0, `the fragment must ride out the flap: ${r.stderr}`);
  const all = lines();
  assert.deepEqual(all.filter((l) => l.startsWith("https://api.github.com/")), [], "the API fallback must never fire while retries succeed");
  const direct = all.filter((l) => l.startsWith("https://github.com/"));
  assert.equal(direct.length, 7, "5 assets: fd burns 2 failed attempts then succeeds, the rest fetch first-try");
  assert.equal(direct.filter((l) => l === direct[0]).length, 3, "the first asset shows 2 failed attempts + 1 success");
  assertInstalls(fx, ["fd", "rg", "uv"]);
});

test("when the direct URL 5xxs on every attempt, the API asset fallback serves the same bytes", (t) => {
  const fx = makeFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_DEAD: "1" });
  assert.equal(r.status, 0, `the API fallback must complete the build: ${r.stderr}`);
  const all = lines();
  const direct = all.filter((l) => l.startsWith("https://github.com/"));
  assert.equal(direct.length, 30, "5 assets × exactly 6 direct attempts before falling back");
  for (const url of new Set(direct)) {
    assert.equal(direct.filter((l) => l === url).length, 6, `each direct URL must exhaust all 6 attempts: ${url}`);
  }
  const api = all.filter((l) => l.startsWith("https://api.github.com/"));
  assert.equal(api.length, 10, "at most two API requests per asset: 5 lookups + 5 asset fetches");
  api.forEach((l, i) => {
    if (i % 2 === 0) {
      assert.match(l, /releases\/tags\//, "the fallback must resolve the tag BEFORE any asset fetch");
    } else {
      assert.match(l, /releases\/assets\//, "the asset fetch must follow its tag lookup");
    }
  });
  assert.equal(all.filter((l) => l === "header Accept: application/octet-stream").length, 5, "every asset fetch carries Accept: application/octet-stream");
  assertInstalls(fx, ["fd", "rg", "uv"]);
});

test("when both paths fail the build dies naming the asset, the tag and both URLs", (t) => {
  const fx = makeFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_DEAD: "1", STUB_API_DEAD: "1" });
  assert.notEqual(r.status, 0, "both paths dead must fail the build");
  const err = r.stderr;
  assert.match(err, /FAILED to download fd-v10\.5\.0-[a-z0-9_]+-unknown-linux-musl\.tar\.gz \(tag v10\.5\.0\)/, "the message must name the asset and tag");
  assert.match(err, /https:\/\/github\.com\/sharkdp\/fd\/releases\/download\/v10\.5\.0\//, "the message must name the direct URL");
  assert.match(err, /https:\/\/api\.github\.com\/repos\/sharkdp\/fd\/releases\/tags\/v10\.5\.0/, "the message must name the API URL");
  assert.equal(existsSync(join(fx.bin, "fd")), false, "no partial install");
  assert.equal(existsSync(join(fx.bin, "rg")), false, "no partial install");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "no partial install");
  assert.deepEqual(lines().filter((l) => l.startsWith("https://api.github.com/") && /assets\//.test(l)), [], "an unresolvable tag must not reach the asset endpoint");
});

test("a tarball whose digest misses fd's real pin fails the build (the pin is enforced)", (t) => {
  const fx = makeFixture(t);
  const frag = specializeStep(fx.stage);
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a digest mismatch against the baked fd pin must fail the build");
  assert.match(r.stderr, /sha256 mismatch for fd-v10\.5\.0-[a-z0-9_]+-unknown-linux-musl\.tar\.gz \(tag v10\.5\.0\)/);
  assert.equal(existsSync(join(fx.bin, "fd")), false, "the mismatched tarball must never be installed");
});

test("a ripgrep tarball whose upstream .sha256 disagrees fails the build and is never installed", (t) => {
  const fx = makeFixture(t, { rgSha: "wrong" });
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "the standalone sha256sum statement must fail the build on a mismatch");
  assert.match(r.stdout, /FAILED/, "sha256sum must name the failed artifact");
  assert.match(r.stderr, /WARNING/, "sha256sum must summarize the mismatch on stderr");
  assert.equal(existsSync(join(fx.bin, "fd")), true, "fd passed its own pin before rg failed");
  assert.equal(existsSync(join(fx.bin, "rg")), false, "the tampered rg must never be installed");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "the step must stop at the failed verification");
});

test("a uv tarball whose upstream .sha256 disagrees fails the build and is never installed", (t) => {
  const fx = makeFixture(t, { uvSha: "wrong" });
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "the standalone sha256sum statement must fail the build on a mismatch");
  assert.equal(existsSync(join(fx.bin, "fd")), true);
  assert.equal(existsSync(join(fx.bin, "rg")), true, "honest ripgrep installed before uv failed");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "the tampered uv must never be installed");
});

test("the helper verifies a matching pinned digest and discards the artifact on a mismatch", (t) => {
  const fx = makeFixture(t);
  const dest = join(fx.dir, "helper-out.tar.gz");
  const asset = `fd-v10.5.0-${fx.arch}-unknown-linux-musl.tar.gz`;
  const ok = fx.runHelper(["sharkdp/fd", "v10.5.0", asset, dest, sha256(fx.tarballs.fd)]);
  assert.equal(ok.status, 0, `verified fetch must succeed: ${ok.stderr}`);
  assert.match(ok.stdout, /fetched via direct/);
  const bad = fx.runHelper(["sharkdp/fd", "v10.5.0", asset, dest, "0".repeat(64)]);
  assert.notEqual(bad.status, 0, "a digest mismatch must fail the helper");
  assert.match(bad.stderr, /sha256 mismatch for /, "the mismatch message must name the asset");
  assert.equal(existsSync(dest), false, "the mismatched artifact must be discarded");
});

test("the helper refuses a wrong argument count instead of guessing", (t) => {
  const fx = makeFixture(t);
  const r = fx.runHelper(["sharkdp/fd", "v10.5.0", "asset-only-three"]);
  assert.equal(r.status, 2, "usage refusal exits 2");
  assert.match(r.stderr, /usage: ghfetch /);
});

test("the ghfetch helper has ONE source and both Dockerfiles bake it byte-identically (#497)", (t) => {
  assertParsedAsPosixSh(t, extractHelper(), "ghfetch.sh");
  assert.equal(bakedHelper(renderedTui()), extractHelper(), "the interactive Dockerfile must bake bin/lib/tpl/ghfetch.sh.tpl verbatim — a divergence would ship a different helper than the suite tests");
  assert.equal(bakedHelper(renderedAfk()), extractHelper(), "the AFK Dockerfile must bake the same helper, so a fresh sandbox commits without downloading anything");
});

test("the gitleaks layer installs the pinned release, verifies the digest and asserts the version (#497)", (t) => {
  const fx = makeFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag);
  assert.equal(r.status, 0, `the gitleaks step must install the pinned release: ${r.stderr}`);
  const gl = join(fx.bin, "gitleaks");
  assert.ok(existsSync(gl), "BIN/gitleaks must be installed");
  const out = spawnSync(gl, ["version"], { encoding: "utf8", timeout: 30000 });
  assert.equal(out.status, 0, "the installed gitleaks must be executable");
  assert.match(out.stdout, /v8\.30\.1/, "the installed binary must be the served payload's bytes");
  assert.equal(existsSync(join(fx.stage, "tmp", "gitleaks.tgz")), false, "the tarball must be cleaned up");
  assert.equal(existsSync(join(fx.stage, "tmp", "gitleaks")), false, "the extracted binary must be cleaned up");
});

test("a gitleaks tarball whose digest misses the pin fails the build and is never installed (#497)", (t) => {
  const fx = makeFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: "0".repeat(64) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a digest mismatch must fail the build");
  assert.match(r.stderr, /sha256 mismatch for gitleaks_8\.30\.1_linux_/, "the mismatch message must name the asset");
  assert.equal(existsSync(join(fx.bin, "gitleaks")), false, "the mismatched tarball must never be installed");
});

test("a gitleaks binary that reports the wrong version fails the build (#497)", (t) => {
  const fx = makeFixture(t, { gitleaksVersion: "v9.9.9" });
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a version outside the pin must fail the build");
  assert.match(r.stderr, /gitleaks version mismatch: expected 8\.30\.1, got v9\.9\.9/, "the message must name both versions");
});

test("an unsupported architecture fails the gitleaks install loudly, never silently (#497)", (t) => {
  const fx = makeFixture(t);
  const frag = specializeGitleaks(fx.stage);
  const { r } = fx.run(frag, { STUB_UNAME_ARCH: "mips" });
  assert.notEqual(r.status, 0, "an unknown arch must fail the build");
  assert.match(r.stderr, /unsupported architecture for the gitleaks install: mips/, "the message must name the arch so the failure is actionable");
  assert.equal(existsSync(join(fx.bin, "gitleaks")), false, "nothing is installed on an unsupported arch");
});

test("the gitleaks install rides the helper's API fallback when the release URL flaps (#497)", (t) => {
  const fx = makeFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag, { STUB_DIRECT_DEAD: "1" });
  assert.equal(r.status, 0, `the API fallback must complete the gitleaks install: ${r.stderr}`);
  assert.ok(existsSync(join(fx.bin, "gitleaks")), "the fallback serves the same pinned bytes");
});

test("the gitleaks step is the FIRST consumer in both Dockerfiles — a commit-time install needs no network (#497)", () => {
  for (const [name, text] of [["Dockerfile.tpl", renderedTui()], ["Dockerfile.afk.tpl", renderedAfk()]]) {
    const step = extractGitleaksStep(text);
    assert.match(step, /GL_SHA256="?[0-9a-f]{64}/, `${name}: the digest must be baked, never fetched`);
    assert.match(step, /gitleaks version/, `${name}: the step must prove the binary runs`);
    assert.match(step, /gitleaks_\$\{GL_VERSION\}_linux_\$\{GL_ARCH\}\.tar\.gz/, `${name}: the asset name is built from the pinned version, never a hard-coded file`);
  }
});
