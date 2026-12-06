import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
  if (mode === 0) throw new Error(`${name} is not executable, so PATH lookups would run the host tool`);
}

const CURL = [
  'out=""; url=""',
  'while [ $# -gt 0 ]; do case "$1" in -o) shift; out="$1" ;; -*) ;; *) url="$1" ;; esac; shift; done',
  'printf "%s\\n" "$url" >> "$CURL_LOG"',
  '[ -n "${CURL_FAIL:-}" ] && exit 22',
  'cp "$ASSET_FILE" "$out"',
].join("\n");

const UNAME = 'case "$*" in -s) echo Linux ;; -m) echo "$FAKE_MACHINE" ;; *) echo "Linux $FAKE_MACHINE" ;; esac';

const SYSTEM = ["sh", "bash", "awk", "grep", "dirname", "cp", "mkdir", "rm", "mktemp", "tar", "sha256sum", "shasum", "install"];
const SHA_EITHER_OF = ["sha256sum", "shasum"];

function sysbinOf(base) {
  const dir = join(base, "sys");
  mkdirSync(dir);
  const linked = new Set();
  for (const name of SYSTEM) {
    const r = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" });
    const found = r.stdout.trim();
    if (found.startsWith("/")) {
      symlinkSync(found, join(dir, name));
      linked.add(name);
    }
  }
  const missing = SYSTEM.filter((name) => !SHA_EITHER_OF.includes(name) && !linked.has(name));
  if (missing.length) throw new Error(`the host has no ${missing.join(", ")}, so the fixture would fail later inside tools.sh with a symptom instead of naming it`);
  if (!SHA_EITHER_OF.some((name) => linked.has(name))) throw new Error("the host has neither sha256sum nor shasum, so the fixture cannot digest the asset");
  return dir;
}

export function makeFixture({ machine = "x86_64", payload = PAYLOAD, row = null } = {}) {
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
  const sysbin = sysbinOf(base);
  return { base, bin, bindir, sysbin, asset, curlLog, machine, env: { CURL_LOG: curlLog, ASSET_FILE: asset, FAKE_MACHINE: machine } };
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
    env: { ...clean, PATH: `${fx.bin}:${fx.bindir}:${fx.sysbin}`, CEZAR_BIN_DIR: fx.bindir, HOME: fx.base, ...fx.env },
  });
  if (r.status === null) throw new Error("the tool run died on a signal, so its output cannot be trusted");
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

export const fetchedUrls = (fx) => (existsSync(fx.curlLog) ? readFileSync(fx.curlLog, "utf8").trim().split("\n").filter(Boolean) : []);

export const installed = (fx) => join(fx.bindir, "zanity");

export const installedIs = (fx) => existsSync(installed(fx)) && readFileSync(installed(fx), "utf8") === PAYLOAD;
