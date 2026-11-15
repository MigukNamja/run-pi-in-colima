/**
 * Seam: the no-comments policy gate's Dockerfile fixtures — a line scanner
 * where `#` comments only at line start, parser directives kept, heredoc
 * bodies data (part of the comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { check } from "./lib/gate-harness.mjs";

/** ----- dockerfile ----- */
const DOCKER_FIXTURES = [
  { name: "parser directive kept", code: "# syntax=docker/dockerfile:1\nFROM scratch\n", comment: false },
  { name: "line-initial comment flagged", code: "FROM scratch\n# nope\n", comment: true },
  { name: "trailing hash is literal instruction text", code: "RUN echo x#y\n", comment: false },
  { name: "heredoc body is data", code: "RUN <<EOT\necho x\n# data\nEOT\n", comment: false },
  { name: "comment after a directive region is still a comment", code: "# syntax=docker/dockerfile:1\nFROM scratch\n# nope\n", comment: true },
];

for (const f of DOCKER_FIXTURES) {
  test(`dockerfile: ${f.name}`, () => {
    const r = check("Dockerfile.probe", f.code);
    assert.equal(r.status, f.comment ? 1 : 0, `tool said:\n${r.stdout}`);
  });
}
