import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { scratchDir } from "../../../../harness/lib/tmpsweep.mjs";

export const ROOT = resolve(import.meta.dirname, "../../../..");
export const PAYLOAD = "#!/bin/sh\necho \"zanity 0.7.1\"\n";
export const PINNED = { version: "0.7.1", tag: "v0.7.1", repo: "benomahony/zanity", asset: "zanity-linux-{arch}" };

export const digestOf = (text) => createHash("sha256").update(text).digest("hex");

export const binaryRow = (shaX64 = digestOf(PAYLOAD), shaArm64 = shaX64) =>
  `zanity|binary|${PINNED.version}|${PINNED.tag}|${PINNED.repo}|${PINNED.asset}|-|${shaX64}|${shaArm64}|-`;

function stub(dir, name, body) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  const mode = statSync(file).mode & 0o111;
  if (mode === 0) {
    rmSync(file, { force: true });
    throw new Error(`${name} is not executable, so PATH lookups would run the host tool`);
  }
}

const CURL = [
  'out=""; url=""',
  'while [ $# -gt 0 ]; do case "$1" in -o) shift; out="$1" ;; -*) ;; *) url="$1" ;; esac; shift; done',
  'printf "%s\\n" "$url" >> "$CURL_LOG"',
  '[ -n "${CURL_FAIL:-}" ] && exit 22',
  'cp "$ASSET_FILE" "$out"',
].join("\n");

const UNAME = 'case "$*" in -s) echo Linux ;; -m) echo "$FAKE_MACHINE" ;; *) echo "Linux $FAKE_MACHINE" ;; esac';

const HOST_PATH = process.env.PATH ?? "";
const HASHERS = ["sha256sum", "shasum"];
const REQUIRED = ["awk", "cp", "dirname", "grep", "install", "mkdir", "mktemp", "rm"];
const SYSTEM_TOOLS = [...REQUIRED, ...HASHERS, "tar"];
const RESOLVED = new Map();

function resolveTool(name) {
  if (!RESOLVED.has(name)) {
    const found = spawnSync("sh", ["-c", 'command -v "$1"', "sh", name], { encoding: "utf8", env: { PATH: HOST_PATH } }).stdout.trim();
    RESOLVED.set(name, found.startsWith("/") ? found : null);
  }
  return RESOLVED.get(name);
}

function sysBin(base) {
  const dir = join(base, "sys");
  mkdirSync(dir);
  for (const name of SYSTEM_TOOLS) {
    const found = resolveTool(name);
    if (found) symlinkSync(found, join(dir, name));
  }
  const missing = REQUIRED.filter((name) => !existsSync(join(dir, name)));
  if (!HASHERS.some((name) => existsSync(join(dir, name)))) missing.push(HASHERS.join(" or "));
  if (missing.length) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`${missing.join(", ")} did not resolve on this host, so the fixture would run the install without the tools it calls`);
  }
  return dir;
}

export function makeCezarimageFixture({ machine = "x86_64", payload = PAYLOAD, row = null } = {}) {
  const base = scratchDir("cezarimage-binary-", { cleanup: true });
  const bin = join(base, "stubs");
  const bindir = join(base, "bindir");
  mkdirSync(bin);
  mkdirSync(bindir);
  const asset = join(base, "asset");
  const curlLog = join(base, "curl.log");
  writeFileSync(asset, payload);
  stub(bin, "curl", CURL);
  stub(bin, "uname", UNAME);
  writeFileSync(join(base, "tools.list"), `${row ?? binaryRow(digestOf(payload))}\n`);
  return { base, bin, bindir, sys: sysBin(base), asset, curlLog, machine, env: { CURL_LOG: curlLog, ASSET_FILE: asset, FAKE_MACHINE: machine } };
}

export function addTool(fx, name, version) {
  stub(fx.bindir, name, `echo "${name} ${version}"`);
}

const DRIVER = [
  ". \"$1/vito/cezar/lib/tools.sh\"",
  ". \"$1/vito/cezar/lib/release.sh\"",
  'TOOLS_LIST="$2"',
  'if [ "$3" = census ]; then tools_census; else tools_install_all; fi',
].join("\n");

export function runTools(fx, step = "install") {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/proxy/i.test(k)) delete clean[k];
  const r = spawnSync("/bin/bash", ["-c", DRIVER, "bash", ROOT, join(fx.base, "tools.list"), step], {
    encoding: "utf8",
    env: { ...clean, PATH: `${fx.bin}:${fx.bindir}:${fx.sys}`, CEZAR_BIN_DIR: fx.bindir, HOME: fx.base, ...fx.env },
  });
  if (r.status === null) throw new Error(`the "${step}" run died on signal ${r.signal}, so its output cannot be trusted: rerun the step alone, and when the host kills it again free memory before trusting any result`);
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

export const fetchedUrls = (fx) => (existsSync(fx.curlLog) ? readFileSync(fx.curlLog, "utf8").trim().split("\n").filter(Boolean) : []);

export const installed = (fx) => join(fx.bindir, "zanity");

export const installedIs = (fx) => existsSync(installed(fx)) && readFileSync(installed(fx), "utf8") === PAYLOAD;
