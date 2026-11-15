/**
 * Seam: the no-comments policy gate's YAML fixtures — a line scanner where
 * `#` comments only at line start or after whitespace, with block scalars
 * and quoted strings held as data (part of the
 * comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./lib/gate-harness.mjs";

/** ----- yaml ----- */
const YAML_FIXTURES = [
  { name: "hash inside quoted value", code: 'k: "a # b"\n', comment: false },
  { name: "hash without preceding space", code: "k: a#b\n", comment: false },
  { name: "trailing comment", code: "k: v # c\n", comment: true },
  { name: "block scalar content is data", code: "run: |\n  echo x\n  # data line\n", comment: false },
  { name: "block intro whose content never deepens releases the block", code: "run: |\nvalue\n  # c\n", comment: true },
  { name: "block intro with only blank lines after stays inert", code: "run: |\n\n\n", comment: false },
  { name: "folded scalar content is data", code: "run: >\n  echo x # data\n", comment: false },
  { name: "comment after block intro", code: "run: | # c\n  echo x\n", comment: true },
  { name: "sequence item comment", code: "items:\n  - a\n  # c\n  - b\n", comment: true },
  { name: "multi-line quoted string hides hash", code: 'k: "line one\n  # still inside quotes"\nj: v\n', comment: false },
  { name: "uses-line version pin is a kept directive", code: "jobs:\n  x:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n", comment: false },
  { name: "prose comment on a uses line is still a comment", code: "jobs:\n  x:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # why we pin\n", comment: true },
  { name: "version pin on a non-uses line is a comment", code: "k: v # v1.2.3\n", comment: true },
];

for (const f of YAML_FIXTURES) {
  test(`yaml: ${f.name}`, () => {
    const r = check("probe.yml", f.code);
    assert.equal(r.status, f.comment ? 1 : 0, `tool said:\n${r.stdout}`);
  });
}
