#!/usr/bin/env node
/**
 * nocomments.mjs — the no-comments policy gate (ADR-0016), module-owned.
 *
 * Seam: AGENTS.md "Code comments" + docs/adr/0016-no-comments-in-code.md.
 * Wired into .githooks/pre-commit (behind the same PI_CODING_AGENT marker as
 * the gitleaks gate; pre-merge-commit exec's pre-commit, so merges inherit
 * it) and backstopped by .github/workflows/comment-gate.yml. Manual terminal
 * commits are exempt by the same doctrine as the commit gate; CI is the
 * floor. Installer-PRIVATE: never shipped to provisioned repos, never a
 * SHIPMANIFEST_ENTRIES member (the bin/lib/shipmanifest.sh precedent) — the
 * coverage map (test/libcoveragemap.test.mjs) pins this module's owner test.
 *
 * This file is the thin CLI entry and the contract path: argument dispatch,
 * usage text, and the exit codes (0 clean, 1 findings/failure, 2 usage or
 * internal error). One responsibility per module lives beside it in
 * bin/lib/nocomments/:
 *   io.mjs            exit-code contract, stdout writes, usage/failure text
 *   spans.mjs         text measurement, span emitters shared by the lexers
 *   lang.mjs          the single-owner language map, exclusions, resolveLang
 *   git.mjs           git plumbing (name-status, -U0 ranges, index content)
 *   scan-js.mjs       the js/ts lexer
 *   scan-sh.mjs       the shell lexer (context stack + heredoc queue)
 *   scan-awk.mjs      the awk lexer
 *   scan-yaml.mjs     the yaml line scanner
 *   scan-dockerfile.mjs  the Dockerfile line scanner
 *   scan-py.mjs       Python via the real tokenize probe
 *   scan.mjs          the language-to-lexer registry, bannedSpans
 *   allowlist.mjs     the load-bearing-comment allowlist and its matchers
 *   findings.mjs      findings construction + the tracked-path inventory
 *   fix.mjs           removal construction + parser-verified write gating
 *   commands.mjs      the check/fix/scope mode implementations
 *
 * Policy: code files carry no comments. Kept forms: JSDoc `/** ... *​/`
 * blocks (API docs, including the test files' Seam/Catches/Misses headers),
 * shebangs, and Dockerfile parser directives. Everything else — `//`, non-doc
 * `/* ... *​/`, `#` — is a finding. Rationale lives in commit messages,
 * GLOSSARY.md, and docs/adr/.
 *
 * Modes (exit 0 clean, 1 findings/failure, 2 usage or internal error):
 *   check [--staged | --base <ref>] [--json] [files...] [--all]
 *     --staged   findings only on lines added in the staged diff; content is
 *                read from the INDEX (git cat-file :path), never the working
 *                tree — partial staging reports what is actually committed.
 *     --base REF findings only on lines added since merge-base(REF, HEAD).
 *     no flag    whole-file check over the named files, or --all tracked.
 *   fix [--dry-run] [--all | files...]
 *     strips banned comments in place: full-line comment lines are removed,
 *     trailing comments are cut with the line re-trimmed; JSDoc, shebangs,
 *     and directive comments survive. Verified per language before writing
 *     (see Safety); any verification failure restores the original bytes.
 *   scope
 *     prints the language resolution for every tracked in-scope file — the
 *     single-owner visibility for the language map and exclusions (lang.mjs).
 *
 * Detection rules (each pinned empirically against the real interpreter in
 * test/nocomments.test.mjs — the differential fixtures ARE the spec):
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

import { cmdCheck, cmdFix, cmdScope } from "./nocomments/commands.mjs";
import { EXIT_ERROR, usage } from "./nocomments/io.mjs";

async function main(argv) {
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
