#!/usr/bin/env node
/**
 * nocomments.mjs — the no-comments policy gate, module-owned.
 *
 * Seam: AGENTS.md "Code comments".
 * Installer-PRIVATE: present in the tree, never shipped to provisioned
 * repos, never a SHIPMANIFEST_ENTRIES member (bin/lib/slice/shipmanifest.sh's
 * host-only census). Who calls this at which layer is the folder contract's
 * business — comment-gate/README.md carries the enforcement layers, and
 * docs/architecture/gates.md (row "comments") the inventory of all of them.
 * The coverage map (guards/libcoveragemap.test.mjs) pins this module's owner
 * test at comment-gate/test/nocomments.test.mjs.
 *
 * This file is the thin CLI entry and the contract path: argument dispatch,
 * usage text, and the exit codes (0 clean, 1 findings/failure, 2 usage or
 * internal error). One responsibility per module lives beside it in
 * comment-gate/src/nocomments/:
 *   io.mjs            exit-code contract, stdout writes, usage/failure text
 *   spans.mjs         text measurement, span emitters shared by the lexers
 *   lang.mjs          the single-owner language map, exclusions, resolveLang
 *   git.mjs           git plumbing (process runner, root, name-status, unquote)
 *   git-diff.mjs      the -U0 added-range collection + index content reads
 *   scan-js.mjs       the js/ts lexer's token walk
 *   scan-js-token.mjs  the js token leaf: regex data, regex body, word end
 *   scan-js-body.mjs  the js literal bodies: strings, templates, ${} braces
 *   scan-sh.mjs       the shell lexer's code context + main loop
 *   scan-sh-contexts.mjs  the shell pushed-frame contexts and their openers
 *   scan-sh-heredoc.mjs   the shell heredoc queue
 *   scan-sh-chars.mjs the shell character classes
 *   scan-awk.mjs      the awk lexer
 *   scan-yaml.mjs     the yaml line scanner
 *   scan-dockerfile.mjs  the Dockerfile line scanner
 *   scan-py.mjs       Python via the real tokenize probe
 *   scan.mjs          the language-to-lexer registry, bannedSpans
 *   allowlist.mjs     the load-bearing-comment allowlist and its matchers
 *   findings.mjs      findings construction + the tracked-path inventory
 *   fix.mjs           removal construction (+ fix-verify.mjs: parser verdicts)
 *   commands.mjs      the mode dispatch surface (commands-check/entries/fix.mjs)
 *
 * Policy: code files carry no comments. Kept forms: JSDoc `/** ... *​/`
 * blocks (API docs, including the test files' Seam/Catches/Misses headers),
 * shebangs, and Dockerfile parser directives. Everything else — `//`, non-doc
 * `/* ... *​/`, `#` — is a finding. Rationale lives in commit messages,
 * and GLOSSARY.md for vocabulary.
 *
 * Modes (check / fix / scope), their flags and the exit codes (0 clean,
 * 1 findings/failure, 2 usage or internal error) live in the folder
 * contract's `## Interface` section — comment-gate/README.md.
 *
 * Detection rules (each pinned empirically against the real interpreter in
 * comment-gate/test/nocomments.test.mjs — the differential fixtures ARE the
 * spec):
 *   sh/awk   `#` starts a comment only at word start (after space/tab/newline
 *            or a shell metachar |&;()<>) and outside quotes/heredocs. So
 *            foo=bar#baz, $# , ${v#p} , ${v/#p/r} , and $((16#ff)) are
 *            literal — verified against bash and awk (awk `print 1#2` is a
 *            syntax error, exactly like bash `$((x#0))`).
 *   js/ts    strings, template literals (with ${} recursion), and regex
 *            literals (previous-significant-token heuristic) are tracked;
 *            `/**` opens a kept doc block, any other `/*` a finding.
 *   py       python3's own tokenize emits the COMMENT tokens (zero lexer
 *            risk); docstrings are string literals and never touched.
 *   yaml     `#` after whitespace outside quotes; block scalars (| >) are
 *            data — content lines are never findings.
 *   Dockerfile line-initial `#` only (a trailing # is literal instruction
 *            text); `# syntax=` / `# escape=` in the leading directive
 *            region are kept.
 *
 * Known boundaries (conservative — every one fails toward NOT reporting):
 *   shell heredocs inside $()/backticks, ${x:-"}"}-style quoting inside
 *   parameter expansion, YAML flow collections spanning lines around quotes,
 *   JS regex-literal corner cases (regex-after-`}` reads as division). The
 *   hook consumes check mode only; fix is a reviewed convenience, never the
 *   safety story.
 *
 * Safety (fix mode): the rewritten file must re-scan with ZERO banned
 * comments, then pass the strongest available parser check — python: the
 * AST dump of original and stripped must be IDENTICAL; sh: bash -n;
 * js: node --check; ts/tsx: esbuild transformSync when the devDependency
 * imports (skipped with a note otherwise). Any failure aborts the file.
 *
 * Zero dependencies: node stdlib + the system interpreters (bash, node,
 * python3). Offline, deterministic, no tokens.
 */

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
