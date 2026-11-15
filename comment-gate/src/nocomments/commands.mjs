/**
 * commands.mjs — the three mode implementations, split across their
 * siblings (check in commands-check.mjs over the entry builders in
 * commands-entries.mjs, fix in commands-fix.mjs) and re-exported from here,
 * so the entry's import path and the hook's output contract stay stable.
 * The output contract — exact stdout/stderr strings and exit codes — is
 * pinned by comment-gate/test/commitgate.test.mjs and
 * comment-gate/test/nocomments.test.mjs.
 */

export { cmdCheck, cmdScope } from "./commands-check.mjs";
export { cmdFix } from "./commands-fix.mjs";
