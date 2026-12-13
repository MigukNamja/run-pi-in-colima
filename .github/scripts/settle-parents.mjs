import assert from "node:assert/strict";
import { makeGh } from "../../afk-run/src/afkq/afkq-gh.mjs";
import { parentOf, settleParentsOf, sweepUmbrellas } from "../../afk-run/src/afkq/afkq-parents.mjs";

const [verb, raw] = process.argv.slice(2);
const n = Number(raw);
const sweep = verb === "sweep";
const gh = makeGh({ repoRoot: process.cwd() });

const log = (text) => {
  assert(typeof text === "string", `log handed ${JSON.stringify(text)} to the operator's stderr, and every line it carries is a reason a settle or a sweep did nothing — a value that is not text reaches the terminal as "undefined"`);
  assert(text.length > 0, `log wrote ${JSON.stringify(text)} to the operator, and parentOf reports each umbrella it left alone by this line — a blank one says a settle ran without saying what it did`);
  process.stderr.write(`${text}\n`);
};

try {
  if (!sweep && (!Number.isInteger(n) || n <= 0)) throw new Error("usage: settle-parents.mjs parent|settle <issue number> | sweep");
  if (sweep) await sweepUmbrellas({ gh, root: process.cwd() });
  else if (verb === "parent") process.stdout.write(`${(await parentOf(gh, n, log)) ?? ""}\n`);
  else if (verb === "settle") await settleParentsOf({ gh, root: process.cwd(), n });
  else throw new Error(`unknown verb ${verb}`);
} catch (e) {
  log(`settle-parents: ${e?.message ?? e} — nothing changed`);
}
