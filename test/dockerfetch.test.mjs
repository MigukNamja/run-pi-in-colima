import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const TPL = join(repoRoot, "bin", "lib", "tpl", "Dockerfile.tpl");

const FD_PIN_AARCH64 = "d76c4317f7d5dba69f8a2a15856c90c777e7f0dd4e85f0de8c76de6992c374d4";
const FD_PIN_X86_64 = "761c72dc8e120d85b22292063be8a796e2eeb20eb3e4f38b8fa2343ccf3514a7";
const GHFETCH_REDIRECT = '> "$STAGE/ghfetch.sh"; \\';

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

function tplLines() {
  return readFileSync(TPL, "utf8").split("\n");
}

function ghfetchAnchor(lines = tplLines()) {
  const anchor = lines.findIndex((l) => l.includes(GHFETCH_REDIRECT));
  assert.ok(anchor !== -1, "the ghfetch printf redirect is missing from Dockerfile.tpl");
  return anchor;
}

function extractHelper() {
  const lines = tplLines();
  const anchor = ghfetchAnchor(lines);
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].trim() === "printf '%s\\n' \\") { start = i; break; }
    if (lines[i].startsWith("RUN ")) break;
  }
  assert.ok(start !== -1 && start < anchor, "the ghfetch printf block must sit inside the tool-baking RUN step");
  const args = [];
  for (const raw of lines.slice(start + 1, anchor)) {
    const s = raw.trim();
    assert.ok(s.endsWith(" \\"), `printf arg line lacks its continuation: ${raw}`);
    const tok = s.slice(0, -1).trim();
    assert.ok(tok.startsWith("'") && tok.endsWith("'"), `printf arg is not a single-quoted token: ${raw}`);
    assert.ok(!tok.slice(1, -1).includes("'"), `token carries an inner single quote — extraction would mis-reconstruct it: ${raw}`);
    args.push(tok.slice(1, -1));
  }
  return args.join("\n") + "\n";
}

function extractStep() {
  const lines = tplLines();
  const anchor = ghfetchAnchor(lines);
  let start = -1;
  for (let i = anchor; i >= 0; i--) {
    if (lines[i].startsWith("RUN ")) { start = i; break; }
  }
  assert.ok(start !== -1 && start < anchor, "the ghfetch block must live inside a RUN step");
  let end = start;
  while (end + 1 < lines.length && lines[end].endsWith(" \\")) end++;
  return lines.slice(start, end + 1).map((l) => (l.startsWith("RUN ") ? l.slice(4) : l)).join("\n");
}

function specializeStep(stage, { fdPin = null } = {}) {
  let frag = extractStep();
  frag = frag.replace("BIN=/home/agent/.pi/agent/bin", () => `BIN=${join(stage, "bin")}`);
  frag = frag.replace("STAGE=/tmp", () => `STAGE=${stage}`);
  if (fdPin) {
    frag = frag.replace(FD_PIN_AARCH64, () => fdPin).replace(FD_PIN_X86_64, () => fdPin);
  }
  return frag;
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

function makeFixture(t, { rgSha = "honest", uvSha = "honest" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dockerfetch-"));
  const stage = join(dir, "stage");
  const payloads = join(dir, "payloads");
  const stubBin = join(dir, "stub");
  mkdirSync(stage, { recursive: true });
  mkdirSync(payloads, { recursive: true });
  mkdirSync(stubBin, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFileSync(join(stubBin, "curl"), STUB_CURL);
  writeFileSync(join(stubBin, "sleep"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(stubBin, "curl"), 0o755);
  chmodSync(join(stubBin, "sleep"), 0o755);
  if (!hasRealSha256sum()) {
    writeFileSync(join(stubBin, "sha256sum"), SHA256SUM_SHIM);
    chmodSync(join(stubBin, "sha256sum"), 0o755);
  }

  const arch = hostArch();
  const payload = (inner, file, content) => {
    const b = join(dir, "tarbuild", inner);
    mkdirSync(b, { recursive: true });
    writeFileSync(join(b, file), content);
    const out = join(payloads, `${inner}.tar.gz`);
    const r = spawnSync("tar", ["czf", out, "-C", join(dir, "tarbuild"), inner]);
    assert.equal(r.status, 0, `tar czf ${inner} failed: ${r.stderr}`);
    return out;
  };
  const fdTar = payload(`fd-v10.5.0-${arch}-unknown-linux-musl`, "fd", "#!/bin/sh\necho fd-test-binary\n");
  const rgTar = payload(`ripgrep-15.2.0-${arch}-unknown-linux-musl`, "rg", "#!/bin/sh\necho rg-test-binary\n");
  const uvTar = payload(`uv-${arch}-unknown-linux-musl`, "uv", "#!/bin/sh\necho uv-test-binary\n");

  const rgShaName = `ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const uvShaName = `uv-${arch}-unknown-linux-musl.tar.gz.sha256`;
  const rgShaFile = join(payloads, rgShaName);
  const uvShaFile = join(payloads, uvShaName);
  const zero = "0".repeat(64);
  writeFileSync(rgShaFile, `${rgSha === "honest" ? sha256(rgTar) : zero}  ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz\n`);
  writeFileSync(uvShaFile, `${uvSha === "honest" ? sha256(uvTar) : zero}  uv-${arch}-unknown-linux-musl.tar.gz\n`);

  const assets = [];
  let id = 100;
  const addAsset = (name, file) => {
    id += 1;
    assets.push({ name, id });
    cpSync(file, join(payloads, `asset-${id}`));
  };
  addAsset(`fd-v10.5.0-${arch}-unknown-linux-musl.tar.gz`, fdTar);
  addAsset(`ripgrep-15.2.0-${arch}-unknown-linux-musl.tar.gz`, rgTar);
  addAsset(rgShaName, rgShaFile);
  addAsset(`uv-${arch}-unknown-linux-musl.tar.gz`, uvTar);
  addAsset(uvShaName, uvShaFile);
  writeFileSync(join(dir, "release.json"), JSON.stringify({ assets }));

  const log = join(dir, "curl.log");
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
  return { dir, stage, payloads, stubBin, bin: join(stage, "bin"), log, arch, tarballs: { fd: fdTar, rg: rgTar, uv: uvTar }, run, runHelper };
}

function assertInstalls(fx, which) {
  for (const tool of which) {
    const p = join(fx.bin, tool);
    assert.ok(existsSync(p), `BIN/${tool} must be installed`);
    const r = spawnSync(p, { encoding: "utf8", timeout: 30000 });
    assert.equal(r.status, 0, `BIN/${tool} must be executable`);
    assert.match(r.stdout, new RegExp(`${tool}-test-binary`), `BIN/${tool} must be the served payload's bytes`);
  }
  if (which.includes("uv")) {
    const uvx = join(fx.bin, "uvx");
    assert.ok(existsSync(uvx), "BIN/uvx must be symlinked");
    assert.equal(readlinkSync(uvx), "uv");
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
  assert.match(frag, /"\$STAGE\/ghfetch\.sh" sharkdp\/fd v10\.5\.0 "[^"]+" "[^"]+" "\$FD_SHA256";/, "the fd pin must reach the helper's sha256 argument");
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
