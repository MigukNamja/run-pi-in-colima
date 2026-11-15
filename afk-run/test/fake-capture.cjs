"use strict";
const fs = require("node:fs");
const path = require("node:path");

const DARK = process.argv.includes("--dark");
const SKIP = new Set(["node_modules", ".git", "coverage", ".sandcastle"]);
const records = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) {
      if (SKIP.has(e.name)) continue;
      walk(f);
    } else if (e.name.endsWith(".mjs")) {
      const lines = fs.readFileSync(f, "utf8").split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      const rel = path.relative(process.cwd(), f).replace(/\\/g, "/");
      records.push(
        ["SF:" + rel, ...lines.map((_, i) => `DA:${i + 1},${DARK ? 0 : 1}`), `LF:${lines.length}`, `LH:${lines.length}`, "end_of_record"].join("\n"),
      );
    }
  }
};
walk(".");
fs.mkdirSync("coverage", { recursive: true });
fs.writeFileSync("coverage/js-lcov.info", records.join("\n") + "\n");
