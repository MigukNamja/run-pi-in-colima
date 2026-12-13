import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { cpTree } from "./cptree.mjs";

const PIMIRROR = resolve(import.meta.dirname, "..", "..", "bin", "lib", "image", "pimirror.sh");

export function writeStampValues(pimirrorlibDir) {
  assert(pimirrorlibDir?.length > 0, `writeStampValues wrote the derived stamp values into ${JSON.stringify(pimirrorlibDir)}, and join() with an empty value writes stampvalues.sh beside the harness — a render then stamps itself with values from a tree other than the one it renders`);
  const r = spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(PIMIRROR)}\npimirror_stamp_values_print`], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`stamp derive failed: ${r.stderr}`);
  assert(r.stdout.length > 0, `writeStampValues derived ${JSON.stringify(r.stdout.length)} bytes of stamp values out of pimirror.sh, and it writes those bytes to stampvalues.sh — an empty derivation stamps the rendered template with nothing and the rendered image cannot be traced back to the inputs it was built from`);
  writeFileSync(join(pimirrorlibDir, "stampvalues.sh"), r.stdout);
}

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const INPUTS = {
  PIMIRROR_TPL_SHA_DOCKERFILE: [
    "bin/lib/slice/tpl/Dockerfile.tpl",
    "tui-run/src/pipatch-cli.mjs",
    "bin/lib/slice/tpl/ghfetch.sh.tpl",
    "bin/lib/slice/tpl/gitcred.sh.tpl",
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
  assert(files.size > 0, `sandboxRoot copied ${JSON.stringify(files.size)} inputs into the sandbox, and the stamp is derived from them — an empty list builds a sandbox with no inputs and derives a stamp over nothing that a caller can compare against`);
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpTree(join(ROOT, f), join(dir, f));
  }
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpTree(join(ROOT, "bin", "lib", "image", "pimirror.sh"), join(dir, "bin", "lib", "image", "pimirror.sh"));
  const lib = join(dir, "bin", "lib", "image", "pimirrorlib");
  rmSync(lib, { recursive: true, force: true });
  cpTree(join(ROOT, "bin", "lib", "image", "pimirrorlib"), lib, { recursive: true, filter: () => true });
  assert(existsSync(join(dir, "bin", "lib", "image", "pimirror.sh")), `sandboxRoot built ${JSON.stringify(dir)} with pimirror.sh inside it, and the stamp probe sources that file — a missing one makes the probe fail on the source rather than reporting the stamp it was built to measure`);
  return dir;
}

export function independentSha(root, files) {
  assert(root?.length > 0, `independentSha hashed the stamp inputs under ${JSON.stringify(root)}, and join() with an empty value hashes them relative to the harness directory — the independent digest then covers this tree's files rather than the sandbox's, and every parity check passes on unrelated bytes`);
  assert(files.length > 0, `independentSha hashed ${JSON.stringify(files.length)} stamp inputs, and a hash over no inputs is the digest of the empty string — the shell's stamp would be compared against the same constant and the check passes for any pair of empty inputs`);
  return createHash("sha256").update(Buffer.concat(files.map((f) => readFileSync(join(root, f))))).digest("hex");
}

export function probe(root, extra = "") {
  assert(root?.length > 0, `probe sourced ${JSON.stringify(join(root, "bin", "lib", "image", "pimirror.sh"))} to ask it for the two stamp values, and an empty root sources this tree's copy — the probe then reports the working tree's stamps instead of the sandbox's`);
  assert(typeof extra === "string", `probe ran ${JSON.stringify(extra)} as the commands between the source line and the stamp readout, and it is spliced straight into that script — a non-string is interpolated as its own text and the probe reports stamps from a script that never ran`);
  return spawnSync("bash", ["-c", `set -euo pipefail\nsource ${JSON.stringify(join(root, "bin", "lib", "image", "pimirror.sh"))}\n${extra}\nprintf '%s\\n' "$PIMIRROR_TPL_SHA_DOCKERFILE" "$PIMIRROR_TPL_SHA_DOCKERFILE_AFK"`], { encoding: "utf8" });
}


export { seedTsx } from "./tsxstub.mjs";
