#!/usr/bin/env node

import assert from "node:assert/strict";
import { cmdCheck, cmdFix, cmdScope } from "./nocomments/commands.mjs";
import { EXIT_ERROR, usage } from "./nocomments/io.mjs";

async function main(argv) {
  assert(Array.isArray(argv), `main dispatched on ${JSON.stringify(argv)}, not an argv list — the CLI hands it process.argv.slice(2)`);
  assert(argv.every((a) => typeof a === "string"), `main matched a mode word against a non-string argv element — check, fix and scope are compared as strings`);
  const [cmd, ...rest] = argv;
  if (cmd === "check") return cmdCheck(rest);
  if (cmd === "fix") return cmdFix(rest);
  if (cmd === "scope") return cmdScope();
  return usage();
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`nocomments: ${err?.stack || err}\n`);
    process.exit(EXIT_ERROR);
  },
);
