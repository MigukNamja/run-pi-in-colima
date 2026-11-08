/**
 * Gitleaks commit gate (project extension).
 *
 * Hard gate for agentic commits: any bash tool call that would create a git
 * commit must pass a gitleaks scan first. Three behaviors:
 *
 *  1. Pre-scan: runs .githooks/pre-commit (the single source of gate logic)
 *     against the staged index before the commit command executes. Fast,
 *     clear feedback: the hook's failure is classified (missing/broken
 *     gitleaks, banned comments, secret finding, anything else) and the
 *     block reason names the matching cause and remediation instead of
 *     labeling every failure a secret-scan failure (#299). Applies to
 *     commit/--amend, merge/rebase/cherry-pick --continue (conflict
 *     resolutions are staged before --continue runs).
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
 *  Named exports exist for the classification suite (comment-gate/test/commitgate.test.mjs);
 *  pi loads only the default factory. */
export const CREATES_COMMIT = [
	/\bgit\b[^|;&]*\scommit\b/,
	/\bgit\s+(?:rebase|merge|cherry-pick)\b[^|;&]*--continue\b/,
	/\bgit\s+(?:merge|rebase)\b(?![^|;&]*--(?:abort|quit)\b)/,
];

/** Known ways to skip the hook layer entirely. Not exhaustive by design —
 *  CI (secret-scan workflow) is the enforcement floor; these catch the common
 *  cases, including git's unambiguous long-option abbreviations and the
 *  marker-stripping evasions that would otherwise reach the exempt path. */
export const BYPASSES = [
	/\bgit\s+commit\b[^|;&]*\s(?:-n|--no-v)/,
	/\bgit\b[^|;&]*-c\s+core\.hooksPath\s*=/i,
	/\bgit\s+(?:merge|rebase|pull)\b[^|;&]*\s--no-verify(?!-)/,
	/\benv\s+(?:-[a-zA-Z]+\s+)*-i\b[^|;&]*\bgit\b/,
	/\benv\s+(?:-[a-zA-Z]+\s+)*--ignore-\w+\b[^|;&]*\bgit\b/,
	/\benv\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*u\s*PI_CODING_AGENT\b/,
	/\benv\s+(?:-[a-zA-Z]+\s+)*--un(?:s(?:e(?:t)?)?)?[=\s]+PI_CODING_AGENT\b/,
	/\bunset\s+(?:-f\s+)?PI_CODING_AGENT\b/,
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

interface BlockVerdict {
	block: true;
	reason: string;
}

const BYPASS_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: hook bypass detected (--no-verify/-n, core.hooksPath override, or " +
			"PI_CODING_AGENT stripped: env -i / --ignore-environment / env -u<name> / env --unset[=]NAME / unset). " +
			"Agentic commits must pass the scan. If the staged content is clean, retry without the bypass.",
};

const CHERRY_STDIN_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: `cherry-pick --stdin` hides which commits would be replayed. " +
		"List the commits explicitly instead so they can be scanned.",
};

const CHERRY_UNSAFE_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: cherry-pick rev(s) contain characters outside the safe ref charset " +
		"[0-9A-Za-z@:._~^+/-]; resolve them to plain SHAs first (e.g. via git rev-parse) and retry.",
};

function touchesCommit(command: string): boolean {
	return CREATES_COMMIT.some((re) => re.test(command)) || CHERRY_PICK.test(command);
}

function cherryScanScript(revs: string[]): string {
	return (
		`cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" && ` +
		RESOLVE_GITLEAKS +
		`"$GL" git --log-opts="${revs.join(" ")} --no-walk=unsorted" --redact`
	);
}

function cherryScanFailureVerdict(scan: { code: number; stdout?: string; stderr?: string }): BlockVerdict {
	const raw = `${scan.stderr ?? ""}\n${scan.stdout ?? ""}`;
	if (/gitleaks is not installed/.test(raw)) {
		return {
			block: true,
			reason:
				"gitleaks gate: cherry-pick blocked — gitleaks is missing or broken, so the incoming-rev scan could not run.\n" +
				"Fix: install gitleaks (the pre-commit hook prints a checksum-verified install instruction when it is absent), then retry.",
		};
	}
	const tail = trimTail(scan.stderr || scan.stdout);
	return {
		block: true,
		reason:
			`gitleaks gate: cherry-pick blocked — incoming commit(s) contain secret-like content (exit ${scan.code}).\n` +
			(tail ? `${tail}\n` : "") +
			"Fix: cherry-pick only clean commits, or clean up the source commit first.",
	};
}

async function cherryPickVerdict(pi: ExtensionAPI, command: string): Promise<BlockVerdict | undefined> {
	if (/--stdin\b/.test(command)) return CHERRY_STDIN_VERDICT;
	const revs = extractCherryPickRevs(command);
	const unsafe = revs.filter((r) => !/^[0-9A-Za-z@:._~^+/-]+$/.test(r));
	if (unsafe.length > 0) return CHERRY_UNSAFE_VERDICT;
	if (revs.length === 0) return undefined;
	const scan = await pi.exec("bash", ["-c", cherryScanScript(revs)], { timeout: 60_000 });
	if (scan.code === 0) return undefined;
	return cherryScanFailureVerdict(scan);
}

async function preScanVerdict(pi: ExtensionAPI): Promise<BlockVerdict | undefined> {
	const result = await pi.exec(
		"bash",
		["-c", 'cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)" && bash .githooks/pre-commit'],
		{ timeout: 30_000 },
	);
	if (result.code === 0) return undefined;
	const verdict = classifyHookFailure(result.code, result.stdout, result.stderr);
	return {
		block: true,
		reason:
			`${verdict.lead}\n` +
			(verdict.headline ? `${verdict.headline}\n` : "") +
			verdict.fix,
	};
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const command = String((event.input as { command?: unknown })?.command ?? "");
		if (!command) return undefined;
		if (BYPASSES.some((re) => re.test(command))) return BYPASS_VERDICT;
		if (!touchesCommit(command)) return undefined;
		if (CHERRY_PICK.test(command)) return cherryPickVerdict(pi, command);
		return preScanVerdict(pi);
	});
}

export type FailureKind = "missing-gitleaks" | "banned-comments" | "secret" | "other";

export interface HookFailureVerdict {
	kind: FailureKind;
	lead: string;
	headline: string;
	fix: string;
}

/** Classify a failed pre-scan by the hook's own output shapes, so the block
 *  reason names the real cause (#299). .githooks/pre-commit prints "gitleaks
 *  is not installed" for a missing or unusable binary; nocomments.mjs prints
 *  "nocomments: N comment(s)" for banned-comment findings; gitleaks prints
 *  "leaks found: N" (plus Finding/RuleID/Fingerprint fields under --verbose)
 *  when it actually finds secrets. Anything else keeps the hook's own output
 *  as the headline. Classification order mirrors the hook's own gate order. */
export function classifyHookFailure(
	code: number,
	stdout: string | undefined,
	stderr: string | undefined,
): HookFailureVerdict {
	const raw = `${stderr ?? ""}\n${stdout ?? ""}`;
	const headline = trimTail(raw);
	if (/gitleaks is not installed/.test(raw)) {
		return {
			kind: "missing-gitleaks",
			lead: "gitleaks gate: commit blocked — gitleaks is missing or broken, so the secret scan could not run.",
			headline,
			fix: "Fix: install gitleaks with the checksum-verified instruction above, then retry. Do not bypass the gate.",
		};
	}
	if (/\bnocomments: \d+ comment/.test(raw)) {
		return {
			kind: "banned-comments",
			lead: "gitleaks gate: commit blocked — the comment gate found banned comment syntax on lines this commit adds.",
			headline,
			fix: "Fix: strip the banned comment(s) — rationale belongs in the commit message, GLOSSARY.md, or docs/adr/. A kept-form comment is restored only via the gate's pinned allowlist (comment-gate/src/nocomments.mjs); never bypass the gate.",
		};
	}
	if (/leaks found: [1-9]\d*/.test(raw) || /(^|\n)\s*(Finding|RuleID|Fingerprint):/.test(raw)) {
		return {
			kind: "secret",
			lead: `gitleaks gate: commit blocked — staged content failed the secret scan (exit ${code}).`,
			headline,
			fix: "Fix: remove the secret from staged changes, or if it is a benign fixture, add a scoped [[allowlists]] entry to .gitleaks.toml. Then retry.",
		};
	}
	return {
		kind: "other",
		lead: `gitleaks gate: commit blocked — the pre-commit hook failed (exit ${code}).`,
		headline,
		fix: "Fix: address the failure shown in the hook output above, then retry.",
	};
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
			i++;
			continue;
		}
		if (tok.startsWith("-")) continue;
		revs.push(tok);
	}
	return revs;
}

/** Keep the last 2000 chars so a huge gitleaks report still fits a block reason. */
function trimTail(text: string | undefined): string {
	return (text ?? "").trim().slice(-2000);
}
