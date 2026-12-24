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

export function trimTail(text: string | undefined): string {
	return (text ?? "").trim().slice(-2000);
}
