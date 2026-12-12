import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { COCKPIT_ENTRY, EXPORT_PATH, STATE_DIR } from "../../../cezar-image/src/cezarimage/cezarimage-shared.mjs";
import { CONTAINER_UID, CezarLaunchError } from "./cezarlaunch-shared.mjs";
import { cockpitDir } from "./cezarlaunch-mounts.mjs";

const SNAPSHOT_HOME = "/snapshot";

export const EXPORT_SCRIPT = [
  'const fs = require("node:fs");',
  'const { spawnSync } = require("node:child_process");',
  `const dir = "${SNAPSHOT_HOME}/secrets";`,
  "fs.mkdirSync(dir, { recursive: true, mode: 0o700 });",
  'const files = JSON.parse(fs.readFileSync(0, "utf8"));',
  'for (const [name, text] of Object.entries(files)) fs.writeFileSync(`${dir}/${name}`, text, { mode: 0o600 });',
  `const r = spawnSync("node", ["${COCKPIT_ENTRY}", "secrets", "export", "--out", "${EXPORT_PATH}"], { stdio: "inherit", env: { PATH: process.env.PATH, CEZ_HOME: "${SNAPSHOT_HOME}", CEZ_SECRETS_KEYCHAIN: "0" } });`,
  "process.exit(r.status ?? 1);",
].join("\n");

export function snapshotSecrets({ home = homedir(), readdir = readdirSync, readFile = (p) => readFileSync(p, "utf8") } = {}) {
  const dir = join(home, ".cezar", "secrets");
  let names;
  try {
    names = readdir(dir);
  } catch (err) {
    if (err?.code === "ENOENT") return {};
    throw new CezarLaunchError(`cannot read ${dir}: refusing to start with a stale secrets export`);
  }
  return Object.fromEntries(names.filter((n) => /^[A-Za-z0-9._-]+\.json$/.test(n)).sort().map((n) => [n, readFile(join(dir, n))]));
}

export function exportArgs({ tag, home = homedir() }) {
  return [
    "run", "--rm", "-i", "--network", "none",
    "--user", String(CONTAINER_UID),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", `${SNAPSHOT_HOME}:mode=0700,uid=${CONTAINER_UID}`,
    "--tmpfs", "/tmp:mode=1777,size=16m",
    "-v", `${cockpitDir(home)}:${STATE_DIR}:rw`,
    "--entrypoint", "node", tag, "-e", EXPORT_SCRIPT,
  ];
}

export function runExport({ docker, tag, home, readdir, readFile }) {
  const input = JSON.stringify(snapshotSecrets({ home, readdir, readFile }));
  try {
    docker(exportArgs({ tag, home }), { input });
  } catch (err) {
    throw new CezarLaunchError(`the secrets export failed in ${tag}: ${String(err?.message ?? err).trim().split("\n")[0]}\nrefusing to start the cockpit on a stale or missing export: rerun launch.sh start, and when it fails again read the export container's own output above, which names the secret file or the in-image command that refused`);
  }
}
