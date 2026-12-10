/**
 * Seam: afk-run/src/humanonlydenial.mjs — the transcript evidence that the
 * read-only lock refused a write (#698).
 *
 * The cases are the ticket's four mutations as the session transcript records
 * them (the toolResult text is the evidence, never the model's prose), plus
 * the negatives that must stay ordinary failures: a permission error on an
 * undeclared path, a denial-shaped line printed by a read, a declared path
 * merely mentioned, and an uncorrelated result.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { humanOnlyDenial } from "../../src/humanonlydenial.mjs";

const SURFACE = { files: ["bin/lib/slice/tpl/Dockerfile.tpl"], dirs: ["bin/lib/image/imagebuildlib"] };

function transcript({ command = "true", text, isError = false }) {
  return [
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command } }] } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError, content: [{ type: "text", text }] } }),
  ].join("\n");
}

test("#698: an edit, a new file, a delete and a rename into a declared path each read as a denial, with the path", () => {
  const edit = transcript({
    command: "echo x > bin/lib/slice/tpl/Dockerfile.tpl",
    text: "sh: 1: cannot create /home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [edit] }), "bin/lib/slice/tpl/Dockerfile.tpl");

  const create = transcript({
    command: "printf '#!/bin/sh\\n' > bin/lib/image/imagebuildlib/extra.sh",
    text: "sh: 1: cannot create /home/agent/workspace/bin/lib/image/imagebuildlib/extra.sh: Read-only file system\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [create] }), "bin/lib/image/imagebuildlib/extra.sh");

  const del = transcript({
    command: "rm bin/lib/slice/tpl/Dockerfile.tpl",
    text: "rm: cannot remove 'bin/lib/slice/tpl/Dockerfile.tpl': Device or resource busy\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [del] }), "bin/lib/slice/tpl/Dockerfile.tpl");

  const rename = transcript({
    command: "git mv scratch.txt bin/lib/image/imagebuildlib/build.sh",
    text: "fatal: renaming 'bin/lib/image/imagebuildlib/build.sh' failed: Device or resource busy\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [rename] }), "bin/lib/image/imagebuildlib/build.sh");
});

test("#698: a caught denial still counts when the command itself succeeded", () => {
  const swallowed = transcript({
    command: "echo x > bin/lib/slice/tpl/Dockerfile.tpl || true; echo done",
    text: "sh: 1: cannot create /home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system\ndone\n",
    isError: false,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [swallowed] }), "bin/lib/slice/tpl/Dockerfile.tpl");
});

test("#698: a denial-shaped line that is not the write stays an ordinary failure", () => {
  const undeclared = transcript({
    command: "echo x > src/other.mjs",
    text: "sh: 1: cannot create /home/agent/workspace/src/other.mjs: Permission denied\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [undeclared] }), null, "a path the set does not declare is never this ticket's business");

  const readOnlyTokenOnUndeclared = transcript({
    command: "echo x > node_modules/x",
    text: "sh: 1: cannot create /home/agent/workspace/node_modules/x: Read-only file system\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [readOnlyTokenOnUndeclared] }), null);

  const printed = transcript({
    command: "grep -n 'Read-only file system' .sandcastle/logs/session.log",
    text: ".sandcastle/logs/session.log:12: sh: 1: cannot create /home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system\n",
    isError: false,
  });
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, transcripts: [printed] }),
    null,
    "a successful read that quotes the error is not a denial — the failing command has to be the write",
  );

  const quotedErrored = transcript({
    command: "ls -l /var/lib",
    text: "cannot create /home/agent/workspace/bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system\n",
    isError: true,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [quotedErrored] }), null, "an errored call that never addressed a locked path is not evidence of the wall");

  const uncorrelated = JSON.stringify({
    type: "message",
    message: { role: "toolResult", toolCallId: "missing", toolName: "bash", isError: true, content: [{ type: "text", text: "cannot create bin/lib/slice/tpl/Dockerfile.tpl: Read-only file system\n" }] },
  });
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, transcripts: [uncorrelated] }),
    null,
    "no matching toolCall means no causal tie: ambiguous evidence keeps the ordinary failure classification",
  );
});

test("#698: naming or reading a declared path is never a denial", () => {
  const mentioned = transcript({
    command: "grep -n FROM bin/lib/slice/tpl/Dockerfile.tpl",
    text: "bin/lib/slice/tpl/Dockerfile.tpl:1:FROM node:22-bookworm\n",
    isError: false,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [mentioned] }), null, "naming a declared path is not a denial");

  const read = transcript({
    command: "cat bin/lib/image/imagebuildlib/build.sh",
    text: "#!/bin/sh\nset -eu\n",
    isError: false,
  });
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [read] }), null);
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: [] }), null);
});

test("#698: a rejected session's attempted write still names the path it was denied", () => {
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, attempts: [{ name: "bash", args: "printf x > bin/lib/slice/tpl/Dockerfile.tpl" }] }),
    "bin/lib/slice/tpl/Dockerfile.tpl",
    "a write the mount makes impossible is blocked even when no toolResult reached the transcript",
  );
  assert.equal(humanOnlyDenial({ surface: SURFACE, attempts: [{ name: "bash", args: "cat bin/lib/slice/tpl/Dockerfile.tpl" }] }), null);
  assert.equal(humanOnlyDenial({ surface: SURFACE, attempts: [{ name: "bash", args: "npm test" }] }), null);
  assert.equal(humanOnlyDenial({ surface: SURFACE, attempts: [] }), null);
});

test("#1656: a transcript the evidence pass reads loosely is not a new failure", () => {
  const root = "/home/agent/workspace";
  const denied = `${root}/bin/lib/image/imagebuildlib/extra.sh`;
  const entry = (message) => JSON.stringify({ type: "message", message });
  const pair = (id, name, text) => [
    entry({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: { command: "rm bin/lib/image/imagebuildlib/extra.sh" } }] }),
    entry({ role: "toolResult", toolCallId: id, isError: true, content: [{ type: "text", text }] }),
  ];
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, transcripts: pair(7, "bash", `rm: cannot remove ${denied}: Device or resource busy`) }),
    "bin/lib/image/imagebuildlib/extra.sh",
    "a numeric call id correlates on both sides exactly as a string one does",
  );
  assert.equal(humanOnlyDenial({ surface: SURFACE, transcripts: pair({ v: 1 }, "bash", `rm: cannot remove ${denied}`) }), null);
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, transcripts: pair("7", "bash", `rm: cannot remove ${denied}`) }),
    null,
    "a result whose call id differs in type from the call that produced it is not correlated",
  );
  assert.equal(
    humanOnlyDenial({ surface: SURFACE, transcripts: pair("c1", "bash", `rm: cannot remove ${root}/${denied}`) }),
    null,
    "a denial text that repeats the sandbox root names no locked path",
  );
  assert.equal(humanOnlyDenial({ surface: { dirs: [""], files: [] }, attempts: [{ name: "write", args: "" }] }), null);
  assert.equal(humanOnlyDenial({ surface: { dirs: [], files: [""] }, attempts: [{ name: "write", args: "" }] }), "");
  assert.equal(humanOnlyDenial({ surface: SURFACE, attempts: [{ name: 7, args: "bin/lib/image/imagebuildlib/extra.sh" }] }), null);
});
