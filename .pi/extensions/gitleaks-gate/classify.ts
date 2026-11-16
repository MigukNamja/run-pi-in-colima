/**
 * Gitleaks commit gate — the verdict vocabulary.
 *
 * BlockVerdict is the tool_call block shape the gate returns; the three
 * canned verdicts cover the bypass, --stdin and unsafe-rev refusals.
 * HookFailureVerdict/FailureKind carry the pre-scan classification
 * (comment-gate/test/commitgate-failures.test.mjs exercises them through
 * the entry's re-export).
 */
export interface BlockVerdict {
	block: true;
	reason: string;
}

export const BYPASS_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: hook bypass detected (--no-verify/-n, core.hooksPath override, or " +
			"PI_CODING_AGENT stripped: env -i / --ignore-environment / env -u<name> / env --unset[=]NAME / unset). " +
			"Agentic commits must pass the scan. If the staged content is clean, retry without the bypass.",
};

export const CHERRY_STDIN_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: `cherry-pick --stdin` hides which commits would be replayed. " +
		"List the commits explicitly instead so they can be scanned.",
};

export const CHERRY_UNSAFE_VERDICT: BlockVerdict = {
	block: true,
	reason:
		"gitleaks gate: cherry-pick rev(s) contain characters outside the safe ref charset " +
		"[0-9A-Za-z@:._~^+/-]; resolve them to plain SHAs first (e.g. via git rev-parse) and retry.",
};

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
			fix: "Fix: strip the banned comment(s) — rationale belongs in the commit message, or GLOSSARY.md if it is vocabulary. A kept-form comment is restored only via the gate's pinned allowlist (comment-gate/src/nocomments.mjs); never bypass the gate.",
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

/** Keep the last 2000 chars so a huge gitleaks report still fits a block reason. */
export function trimTail(text: string | undefined): string {
	return (text ?? "").trim().slice(-2000);
}
