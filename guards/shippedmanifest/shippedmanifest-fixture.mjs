import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

const EXPECTED_SHIPPED = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/launchersession.sh",
  "bin/lib/launcherlib.sh",
  "bin/lib/launcherprelude.sh",
  "bin/lib/advisorstage.sh",
  "bin/lib/secretgate.sh", "bin/lib/verdicts.sh",
  "bin/lib/seamcontract.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/envchecklib/die.sh", "bin/lib/envchecklib/providerdoc.sh",
  "bin/lib/envchecklib/value.sh",
  "bin/lib/envchecklib/store.sh",
  "bin/lib/envchecklib/forward.sh",
  "bin/lib/envchecklib/proxygate.sh",
  "bin/lib/envchecklib/agreement.sh",
  "bin/lib/herdrrelease.sh", "bin/lib/repowisepin.sh",
  "bin/lib/image/imagebuild.sh", "bin/lib/image/imagebuildlib/build.sh", "bin/lib/image/imagebuildlib/smoke.sh", "bin/lib/image/imagebuildlib/pistate.sh",
  "bin/lib/image/pimirror.sh", "bin/lib/image/pimirrorlib/stamp.sh", "bin/lib/image/pimirrorlib/pkg.sh", "bin/lib/image/pimirrorlib/drift.sh", "bin/lib/image/pimirrorlib/refresh.sh",
  "bin/lib/nodedeps.sh",
  "bin/lib/platform.sh",
  "bin/lib/safeinstall.sh",
  "bin/lib/tsname.sh",
  "bin/lib/boundedrun.sh", "bin/lib/gitleakspin.sh", "bin/lib/zanitynotice.sh",
  "bin/lib/afksync.sh",
  "bin/lib/afklog.awk",
  "bin/lib/afkmark.mjs",
  "bin/lib/afkreport.sh", "bin/lib/afkreportlib/banner.sh", "bin/lib/afkreportlib/tracker.sh", "bin/lib/afkreportlib/attribution.sh", "bin/lib/afkreportlib/reconcile.sh", "bin/lib/afkreportlib/staged.sh",
  "bin/lib/afklogrotate.sh",
  "bin/lib/afkrunlog.sh",
  "bin/lib/afkpostrun.sh",
];


export { EXPECTED_SHIPPED, INSTALLER };

export function shippedFixture({ withHerdrrelease = true } = {}) {
  assert(typeof withHerdrrelease === "boolean", `shippedFixture was told ${JSON.stringify(withHerdrrelease)} for withHerdrrelease, and the flag decides whether bin/lib/herdrrelease.sh is on disk — a truthy non-boolean reads as "present" and the pre-#59 case would quietly stop testing a missing file`);
  const dir = mkdtempSync(join(tmpdir(), "shipped-fixture-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) mkdirSync(join(dir, "bin", "lib", lib), { recursive: true });
  const written = [];
  for (const f of EXPECTED_SHIPPED) {
    if (f === "bin/lib/herdrrelease.sh" && !withHerdrrelease) continue;
    writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
    written.push(f);
  }
  assert(existsSync(join(dir, ".git")), `shippedFixture built ${JSON.stringify(dir)} and git init left no .git in it, and init-repo.sh refuses a directory that is not a repository — --clean exits before removing anything and the fixture looks already clean`);
  assert(
    written.length === (withHerdrrelease ? EXPECTED_SHIPPED.length : EXPECTED_SHIPPED.length - 1),
    `shippedFixture wrote ${written.length} of ${EXPECTED_SHIPPED.length} shipped files (herdrrelease present: ${withHerdrrelease}), and a short write leaves --clean reporting removals of files that were never there`,
  );
  return dir;
}

export function shippedClean(dir, args = ["--yes"]) {
  assert(typeof dir === "string" && dir.length > 0, `shippedClean ran the installer over ${JSON.stringify(dir)} as both its working directory and its argument, and an empty value cds into the harness directory — --clean would run against this tree`);
  assert(existsSync(INSTALLER), `shippedClean invoked ${JSON.stringify(INSTALLER)} and it is not there, and bash reports a missing script as exit 127 with no output — that reads as a clean that failed for its own reason rather than as a missing installer`);
  return spawnSync("bash", [INSTALLER, "--clean", ...args, dir], { encoding: "utf8", cwd: dir });
}
