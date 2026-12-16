/**
 * Seam: bin/lib/test/sandboxseed.mjs — the on-disk state a launcher sandbox fixture seeds before
 * it runs a launcher: the .sandcastle asset set (the two .mts entries, both Dockerfiles, the
 * entrypoint, the repository's sandbox modules, the proxy family, the models file and prompt, and
 * the two image-build hashes computed from the Dockerfiles just written) and the credential-proxy
 * store under HOME (providers.json, and the key and forward files at 0600 when the fixture asks for
 * them). What goes in each file is the calling suite's; the set of files, their modes and the
 * hashes are the same for every sandbox.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { copyProxyFamily } from "../../../harness/lib/proxymodules.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const hash = (text) => createHash("sha256").update(text).digest("hex");

export function writeSandcastleAssets(dir, { tui, main, df, dfAfk, entrypoint, models, prompt }) {
  assert(typeof df === "string" && df.startsWith("FROM ") && typeof dfAfk === "string" && dfAfk.startsWith("FROM "), `the sandbox was seeded with the Dockerfile ${JSON.stringify(String(df).slice(0, 40))}, and bin/afk.sh compares .image-build-hash against a hash of the text written here — a file that is not a Dockerfile seeds a hash the launcher refuses`);
  assert([tui, main, entrypoint, models, prompt].every((v) => typeof v === "string" && v.length > 0), `the sandbox was seeded with ${JSON.stringify([tui, main, entrypoint, models, prompt].map((v) => typeof v))} for its entries, entrypoint, models file and prompt, and an empty one reads as a valid file the launcher runs`);
  const sc = (f) => join(dir, ".sandcastle", f);
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(sc("tui.mts"), tui);
  writeFileSync(sc("main.mts"), main);
  writeFileSync(sc("Dockerfile"), df);
  writeFileSync(sc("Dockerfile.afk"), dfAfk);
  writeFileSync(sc("entrypoint.sh"), entrypoint);
  chmodSync(sc("entrypoint.sh"), 0o755);
  for (const mod of ["afklock.mjs", "afksync.mjs"]) copyFileSync(resolve(ROOT, ".sandcastle", mod), sc(mod));
  copyProxyFamily(join(dir, ".sandcastle"));
  writeFileSync(sc("models.json"), models);
  writeFileSync(sc("prompt.md"), prompt);
  writeFileSync(sc(".image-build-hash"), hash(df + entrypoint) + "\n");
  writeFileSync(sc(".image-build-hash-afk"), hash(dfAfk + entrypoint) + "\n");
}
