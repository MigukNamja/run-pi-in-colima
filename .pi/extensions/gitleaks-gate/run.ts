import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BYPASS_VERDICT, CHERRY_STDIN_VERDICT, CHERRY_UNSAFE_VERDICT, classifyHookFailure, trimTail, type BlockVerdict } from "./classify.ts";

export const CREATES_COMMIT = [
	/\bgit\b[^|;&]*\scommit\b/,
	/\bgit\s+(?:rebase|merge|cherry-pick)\b[^|;&]*--continue\b/,
	/\bgit\s+(?:merge|rebase)\b(?![^|;&]*--(?:abort|quit)\b)/,
];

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

export const CHERRY_PICK = /\bgit\s+cherry-pick\b(?![^|;&]*--(?:abort|quit|continue)\b)/;

const RESOLVE_GITLEAKS =
	'export PATH="$HOME/.local/bin:$PATH"; ' +
	'GL="$(command -v gitleaks || true)"; ' +
	'[ -z "$GL" ] && [ -x "$HOME/.local/bin/gitleaks" ] && GL="$HOME/.local/bin/gitleaks"; ' +
	'[ -n "$GL" ] || { echo "gitleaks-gate: gitleaks is not installed"; exit 1; }; ';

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
