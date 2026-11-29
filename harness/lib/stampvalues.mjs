import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { cpTree } from "./cptree.mjs";

const PIMIRROR = resolve(import.meta.dirname, "..", "..", "bin", "lib", "image", "pimirror.sh");

export function writeStampValues(pimirrorlibDir) {
  const r = spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(PIMIRROR)}\npimirror_stamp_values_print`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`stamp derive failed: ${r.stderr}`);
  writeFileSync(join(pimirrorlibDir, "stampvalues.sh"), r.stdout);
}

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const INPUTS = {
  PIMIRROR_TPL_SHA_DOCKERFILE: [
    "bin/lib/slice/tpl/Dockerfile.tpl",
    "tui-run/src/pipatch-cli.mjs",
    "bin/lib/slice/tpl/ghfetch.sh.tpl",
    "bin/lib/slice/tpl/gitcred.sh.tpl",
    "bin/lib/slice/tpl/tstrial.sh.tpl",
    "bin/lib/slice/tpl/hold.sh.tpl",
    "bin/lib/slice/tpl/piwork.sh.tpl",
    "bin/lib/slice/tpl/gitleaks.tpl",
    "bin/lib/image/pimirrorlib/stampepoch",
  ],
  PIMIRROR_TPL_SHA_DOCKERFILE_AFK: [
    "bin/lib/slice/tpl/Dockerfile.afk.tpl",
    "bin/lib/slice/tpl/ghfetch.sh.tpl",
    "bin/lib/slice/tpl/gitcred.sh.tpl",
    "bin/lib/image/pimirrorlib/stampepoch",
  ],
};

export function sandboxRoot() {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-stamp-"));
  const files = new Set(Object.values(INPUTS).flat());
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpTree(join(ROOT, f), join(dir, f));
  }
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpTree(join(ROOT, "bin", "lib", "image", "pimirror.sh"), join(dir, "bin", "lib", "image", "pimirror.sh"));
  const lib = join(dir, "bin", "lib", "image", "pimirrorlib");
  rmSync(lib, { recursive: true, force: true });
  cpTree(join(ROOT, "bin", "lib", "image", "pimirrorlib"), lib, { recursive: true, filter: () => true });
  return dir;
}

export function independentSha(root, files) {
  return createHash("sha256").update(Buffer.concat(files.map((f) => readFileSync(join(root, f))))).digest("hex");
}

export function probe(root, extra = "") {
  return spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(join(root, "bin", "lib", "image", "pimirror.sh"))}\n${extra}\nprintf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`], { encoding: "utf8" });
}


export { seedTsx } from "./tsxstub.mjs";
