#!/usr/bin/env node
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";

const store = process.env.ZANITY_STORE;
if (!store) { process.stderr.write("zanity-export: ZANITY_STORE must name the nightly store\n"); process.exit(2); }

const db = new DatabaseSync(store, { readOnly: true });
const rows = db.prepare(
  `SELECT DISTINCT o.rule, o.path, o.unit_name, o.unit_hash, l.labelled_at
   FROM labels l JOIN observations o ON o.rule = l.rule AND o.unit_hash = l.unit_hash
   WHERE l.real = 1`
).all();

const key = (e) => {
  assert(typeof e.rule === "string" && e.rule !== "", `key sorts the export on ${JSON.stringify(e)}'s rule, and an entry whose rule is not a text sorts among the lines under a field the reader cannot match to a rule`);
  assert(typeof e.path === "string" && e.path !== "", `key sorts the export on the ${JSON.stringify(e.unit_name)} entry's path, and a path that is not a text sorts the file under "undefined" where the reader matches entries to files`);
  return `${e.rule}\t${e.path}\t${e.unit_name}`;
};
const entries = rows
  .map((r) => ({ rule: r.rule, path: r.path, unit_name: r.unit_name, unit_hash: r.unit_hash, message: `${r.rule} confirmed in ${r.unit_name}`, labelled_at: r.labelled_at }))
  .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

const text = `${JSON.stringify(entries, null, 2)}\n`;
if (process.argv[2]) writeFileSync(process.argv[2], text); else process.stdout.write(text);
if (entries.length) process.stderr.write(`zanity-export: ${entries.length} confirmed finding(s) — committing them stops the line: every push is refused until each is fixed and landed from a machine whose model server answers.\n`);
