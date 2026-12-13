import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function seedTsx(dir) {
  assert(typeof dir === "string" && dir.length > 0, `seedTsx was asked to plant a tsx stub at ${JSON.stringify(dir)}, and an empty root joins to a relative node_modules/.bin — the stub would land in whichever tree the process happens to be standing in and shadow the real tsx there`);
  const bin = join(dir, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const stub = join(bin, "tsx");
  writeFileSync(stub, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  const mode = statSync(stub).mode;
  assert((mode & 0o111) !== 0, `seedTsx planted ${JSON.stringify(stub)} at mode 0${mode.toString(8)}, and the caller puts node_modules/.bin on PATH and execs tsx straight off it — a stub the shell cannot run fails with EACCES rather than exiting 0, so a permission fault reads as a missing runtime`);
}