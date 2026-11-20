import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { landParkedBranch } from "./afkqueue.mjs";

export * from "./afkparked-lib.mjs";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "land") {
  landParkedBranch({ repoRoot: process.cwd(), ticket: Number(process.argv[3]) }).then((res) => {
    process.exitCode = res.outcome === "synced" ? 0 : 1;
  });
}
