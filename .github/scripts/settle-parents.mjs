import { makeGh } from "../../afk-run/src/afkq/afkq-gh.mjs";
import { parentOf, settleParentsOf, sweepUmbrellas } from "../../afk-run/src/afkq/afkq-parents.mjs";

const [verb, raw] = process.argv.slice(2);
const n = Number(raw);
const sweep = verb === "sweep";
const gh = makeGh({ repoRoot: process.cwd() });

try {
  if (!sweep && (!Number.isInteger(n) || n <= 0)) throw new Error("usage: settle-parents.mjs parent|settle <issue number> | sweep");
  if (sweep) await sweepUmbrellas({ gh, root: process.cwd() });
  else if (verb === "parent") process.stdout.write(`${(await parentOf(gh, n, (text) => process.stderr.write(`${text}\n`))) ?? ""}\n`);
  else if (verb === "settle") await settleParentsOf({ gh, root: process.cwd(), n });
  else throw new Error(`unknown verb ${verb}`);
} catch (e) {
  process.stderr.write(`settle-parents: ${e?.message ?? e} — nothing changed\n`);
}
