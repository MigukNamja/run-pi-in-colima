/**
 * Gitleaks commit gate (project extension).
 *
 * Hard gate for agentic commits: any bash tool call that would create a git
 * commit must pass a gitleaks scan first. Three behaviors:
 *
 *  1. Pre-scan: runs .githooks/pre-commit (the single source of gate logic)
 *     against the staged index before the commit command executes. Fast,
 *     clear feedback with an actionable block reason instead of a raw hook
 *     error. Applies to commit/--amend, merge/rebase/cherry-pick --continue
 *     (conflict resolutions are staged before --continue runs).
 *
 *  2. Cherry-pick incoming-rev scan: `git cherry-pick` fires NO git hook
 *     (verified against git 2.34+ behavior), so the gate scans the incoming
 *     commits themselves via `gitleaks git --log-opts="<revs> --no-walk"`
 *     before the cherry-pick runs. This closes the hook hole for manually
 *     created (exempt) commits being replayed by the agent.
 *
 *  3. Bypass catching: blocks commit commands that carry --no-verify / -n,
 *     -c core.hooksPath= overrides, or env -i (which would strip the
 *     PI_CODING_AGENT marker the hook keys on).
 *
 * Honest scope: the pre-scan sees the index at tool-call time. Commands that
 * stage content themselves (`git commit -am`, `git add -A && git commit`)
 * stage AFTER this scan — the real pre-commit / pre-merge-commit hooks catch
 * those at commit time and are the authoritative content gate. Rebase replay
 * (`git rebase <base>`) re-creates no new content beyond what was already
 * gated (or manually exempted) at original commit creation. Server-side, the
 * secret-scan CI workflow backstops everything that lands in a PR or on main.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Commands that will create a commit from the index/incoming content.
 *  Named exports exist for the classification suite (test/commitgate.test.mjs);
 *  pi loads only the default factory. */
export const CREATES_COMMIT = [
	/\bgit\b[^|;&]*\scommit\b/, // commit, commit --amend
	/\bgit\s+(?:rebase|merge|cherry-pick)\b[^|;&]*--continue\b/, // conclude an in-progress sequence
	/\bgit\s+(?:merge|rebase)\b(?![^|;&]*--(?:abort|quit)\b)/, // merge/rebase create or replay commits (#111) — --abort/--quit do not
];

/** Known ways to skip the hook layer entirely. Not exhaustive by design —
 *  CI (secret-scan workflow) is the enforcement floor; these catch the common
 *  cases, including git's unambiguous long-option abbreviations and the
 *  marker-stripping evasions that would otherwise reach the exempt path. */
export const BYPASSES = [
	/\bgit\s+commit\b[^|;&]*\s(?:-n|--no-v)/, // --no-verify incl. --no-v abbreviation
	/\bgit\b[^|;&]*-c\s+core\.hooksPath\s*=/i, // config keys are case-insensitive in git
	/\bgit\s+(?:merge|rebase|pull)\b[^|;&]*\s--no-verify(?!-)/, // skips pre-merge-commit/pre-rebase; (?!-) spares --no-verify-signatures (GPG, not hooks) (#111)
	/\benv\s+(?:-[a-zA-Z]+\s+)*-i\b[^|;&]*\bgit\b/, // env -i strips the whole environment
	/\benv\s+(?:-[a-zA-Z]+\s+)*--ignore-\w+\b[^|;&]*\bgit\b/, // --ignore-environment (any unambiguous prefix) — same strip as -i (#110)
	/\benv\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*u\s*PI_CODING_AGENT\b/, // strip just the marker: -u NAME, attached -uNAME, cluster-final -iu NAME (#110)
	/\benv\s+(?:-[a-zA-Z]+\s+)*--un(?:s(?:e(?:t)?)?)?[=\s]+PI_CODING_AGENT\b/, // same via the long option — --unset[=]NAME and unambiguous prefixes (#110)
	/\bunset\s+(?:-f\s+)?PI_CODING_AGENT\b/, // same, via unset
];

/** Cherry-pick: no hook fires, so incoming revs need their own scan.
 *  Exported for the classification suite. */
export const CHERRY_PICK = /\bgit\s+cherry-pick\b(?![^|;&]*--(?:abort|quit|continue)\b)/;

/** Binary resolution shared by the cherry-pick scan path, mirroring .githooks/pre-commit. */
const RESOLVE_GITLEAKS =
	'export PATH="$HOME/.local/bin:$PATH"; ' +
	'GL="$(command -v gitleaks || true)"; ' +
	'[ -z "$GL" ] && [ -x "$HOME/.local/bin/gitleaks" ] && GL="$HOME/.local/bin/gitleaks"; ' +
	'[ -n "$GL" ] || { echo "gitleaks-gate: gitleaks is not installed"; exit 1; }; ';

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const command = String((event.input as { command?: unknown })?.command ?? "");
		if (!command) return undefined;

		const touchesCommit =
			CREATES_COMMIT.some((re) => re.test(command)) ||
			BYPASSES.some((re) => re.test(command)) ||
			CHERRY_PICK.test(command);
		if (!touchesCommit) return undefined;

		if (BYPASSES.some((re) => re.test(command))) {
			return {
				block: true,
				reason:
					"gitleaks gate: hook bypass detected (--no-verify/-n, core.hooksPath override, or " +
						"PI_CODING_AGENT stripped: env -i / --ignore-environment / env -u<name> / env --unset[=]NAME / unset). " +
						"Agentic commits must pass the scan. If the staged content is clean, retry without the bypass.",
			};
		}

		// Cherry-pick fires no git hook: scan the incoming commits directly.
		// Refuse --stdin (revs unreadable here); everything else yields revs.
		if (CHERRY_PICK.test(command)) {
			if (/--stdin\b/.test(command)) {
				return {
					block: true,
					reason:
						"gitleaks gate: `cherry-pick --stdin` hides which commits would be replayed. " +
						"List the commits explicitly instead so they can be scanned.",
				};
			}
			const revs = extractCherryPickRevs(command);
			const unsafe = revs.filter((r) => !/^[0-9A-Za-z@:._~^+/-]+$/.test(r));
			if (unsafe.length > 0) {
				return {
					block: true,
					reason:
						"gitleaks gate: cherry-pick rev(s) contain characters outside the safe ref charset " +
						"[0-9A-Za-z@:._~^+/-]; resolve them to plain SHAs first (e.g. via git rev-parse) and retry.",
				};
			}
			if (revs.length > 0) {
				const scan = await pi.exec(
					"bash",
					[
						"-c",
						`cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" && ` +
							RESOLVE_GITLEAKS +
							`"$GL" git --log-opts="${revs.join(" ")} --no-walk=unsorted" --redact`,
					],
					{ timeout: 60_000 },
				);
				if (scan.code !== 0) {
					return {
						block: true,
						reason:
							`gitleaks gate: cherry-pick blocked — incoming commit(s) contain secret-like content (exit ${scan.code}).\n` +
							(trimTail(scan.stderr || scan.stdout) ? `${trimTail(scan.stderr || scan.stdout)}\n` : "") +
							"Fix: cherry-pick only clean commits, or clean up the source commit first.",
					};
				}
			}
			return undefined;
		}

		// Everything else: pre-scan the staged index via the shared gate script,
		// anchored to the repo root. The script itself checks PI_CODING_AGENT, so
		// this is a pass-through outside a Pi session.
		const result = await pi.exec(
			"bash",
			["-c", 'cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" && bash .githooks/pre-commit'],
			{ timeout: 30_000 },
		);

		if (result.code === 0) return undefined;

		return {
			block: true,
			reason:
				`gitleaks gate: commit blocked — staged content failed the secret scan (exit ${result.code}).\n` +
				(trimTail(result.stderr || result.stdout) ? `${trimTail(result.stderr || result.stdout)}\n` : "") +
				"Fix: remove the secret from staged changes, or if it is a benign fixture, add a scoped [[allowlists]] entry to .gitleaks.toml. Then retry.",
		};
	});
}

/** Pull the rev arguments out of a `git cherry-pick ...` command. */
function extractCherryPickRevs(command: string): string[] {
	const m = /\bgit\s+cherry-pick\b([^\n]*)/.exec(command);
	if (!m) return [];
	const tokens = m[1].split(/\s+/).filter(Boolean);
	const revs: string[] = [];
	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		if (tok === "-m" || tok === "--mainline") {
			i++; // skip the flag and its numeric argument
			continue;
		}
		if (tok.startsWith("-")) continue; // any flag token: skipped, bias to over-scanning revs
		revs.push(tok);
	}
	return revs;
}

/** Keep the last 2000 chars so a huge gitleaks report still fits a block reason. */
function trimTail(text: string | undefined): string {
	return (text ?? "").trim().slice(-2000);
}
