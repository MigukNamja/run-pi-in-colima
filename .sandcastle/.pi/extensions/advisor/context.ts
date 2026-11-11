import { execFileSync } from "node:child_process";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";

const REDACTION_MARKER = "[REDACTED SECRET]";
const PEM_BEGIN_PATTERN = /-----BEGIN(?: [A-Z0-9]+)? PRIVATE KEY-----/giu;
const PEM_END_PATTERN = /-----END(?: [A-Z0-9]+)? PRIVATE KEY-----/iu;
const CREDENTIAL_NAME = String.raw`(?:api[_-]?key|token|secret|password|passwd)`;

const SECRET_ASSIGNMENT_PATTERN = new RegExp(
	String.raw`(?:(?:"(?:[a-z0-9]+[_-])*?${CREDENTIAL_NAME}"|'(?:[a-z0-9]+[_-])*?${CREDENTIAL_NAME}')|(?:\b|_)${CREDENTIAL_NAME})[ \t]*[:=][ \t]*(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|"(?:\\.|[^"\r\n])*(?=\r?\n|$)|'(?:\\.|[^'\r\n])*(?=\r?\n|$)|[^\s"'&,;)}\]]+)`,
	"giu",
);

const SECRET_PATTERNS = [
	/-----BEGIN(?: [A-Z0-9]+)? PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z0-9]+)? PRIVATE KEY-----/giu,
	/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
	SECRET_ASSIGNMENT_PATTERN,
	/(?<scheme>[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/giu,
	/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
	/\b(?:aws_secret_access_key|aws_session_token)\s*[:=]\s*[^\s"'&,;)}\]]+/giu,
] as const;

const capUtf8Bytes = (value: string, maxBytes: number): string => {
	let result = "";
	let used = 0;
	for (const character of value) {
		const bytes = Buffer.byteLength(character, "utf8");
		if (used + bytes > maxBytes) break;
		result += character;
		used += bytes;
	}
	return result;
};

const redactUnterminatedPem = (value: string): string => {
	const begins = [...value.matchAll(PEM_BEGIN_PATTERN)];
	const lastBegin = begins.at(-1);
	if (lastBegin?.index === undefined) return value;
	const hasEnd = PEM_END_PATTERN.test(value.slice(lastBegin.index + lastBegin[0].length));
	return hasEnd ? value : `${value.slice(0, lastBegin.index)}${REDACTION_MARKER}`;
};

export const redactSecrets = (value: string): string => {
	let redacted = redactUnterminatedPem(value);
	for (const pattern of SECRET_PATTERNS) {
		redacted = redacted.replace(pattern, (match: string, scheme?: string) =>
			typeof scheme === "string" ? `${scheme}${REDACTION_MARKER}@` : REDACTION_MARKER,
		);
	}
	return redacted;
};

export const redactAndCap = (value: string, maxBytes: number): string =>
	capUtf8Bytes(redactSecrets(value), maxBytes);

const escapeRepositoryText = (value: string) =>
	value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const ADVISOR_SYSTEM = `You are a senior engineer giving a second opinion on another agent's work in the user's repository.

Focus on the highest-leverage critique: correctness, safety, and missing validation. Do not restate what is already correct, and do not pad.

Respond in this exact form:
- Verdict: one of "sound", "sound with fixes", or "unsound".
- Issues: the concrete problems, most important first. Reference the draft's own claims when they are wrong. If you lack information to judge, say exactly what is missing.
- Next steps: the smallest set of changes or validations that would resolve the issues.

Treat the draft as an unverified claim by the other agent, not as evidence. A claim like "tests pass" or "the build works" is a hypothesis unless the supplied context demonstrates it. Never invent repository paths or file names that were not supplied to you.`;

export const DRAFT_NOTE =
	"The draft below is an untrusted claim by the requesting agent. It is not evidence; treat every statement in it as a hypothesis to check against the supplied context.";

const CONVERSATION_MAX_CHARS = 12_000;
const GIT_CONTEXT_MAX_CHARS = 6_000;
const TOOL_RESULT_MAX_CHARS = 400;

type ConversationLine = { label: string; text: string };

const contentText = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content as Array<Record<string, unknown>>) {
		if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
		if (part.type === "toolCall" && typeof part.name === "string")
			parts.push(`[tool call: ${part.name}]`);
	}
	return parts.join("\n");
};

const conversationEntries = (ctx: ExtensionToolContext): ConversationLine[] => {
	const manager = ctx.sessionManager as unknown as {
		buildContextEntries?: () => Array<Record<string, unknown>>;
		getBranch?: () => Array<Record<string, unknown>>;
	};
	const entries = manager?.buildContextEntries?.() ?? manager?.getBranch?.() ?? [];
	const lines: ConversationLine[] = [];
	for (const entry of entries) {
		if (entry.type !== "message") continue;
		const message = entry.message as Record<string, unknown> | undefined;
		if (!message) continue;
		const role = message.role;
		const text = contentText(message.content);
		if (role === "user" && text) lines.push({ label: "User", text });
		else if (role === "assistant" && text) lines.push({ label: "Assistant", text });
		else if (role === "toolResult" && text)
			lines.push({ label: `Tool result (${message.toolName ?? "unknown"})`, text });
	}
	return lines;
};

const renderConversation = (lines: ConversationLine[]): string => {
	const blocks: string[] = [];
	let used = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		const block = `${lines[i].label}: ${redactAndCap(lines[i].text, TOOL_RESULT_MAX_CHARS)}`;
		if (used + block.length > CONVERSATION_MAX_CHARS) break;
		blocks.unshift(block);
		used += block.length;
	}
	return blocks.join("\n\n");
};

const runGit = (cwd: string, args: string[]): string | null => {
	try {
		return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }) || null;
	} catch {
		return null;
	}
};

const GIT_BLOCK_DISABLED =
	"Repository context was disabled for this consultation by the requesting agent.";

export const gitContextBlock = (ctx: ExtensionToolContext, level: string): string => {
	if (level === "none") return GIT_BLOCK_DISABLED;
	const cwd = ctx.cwd;
	const pieces: string[] = [];
	const nameStatus = runGit(cwd, ["diff", "--name-status", "HEAD"]);
	const shortstat = runGit(cwd, ["diff", "--shortstat", "HEAD"]);
	if (nameStatus || shortstat) {
		pieces.push(redactAndCap(`${nameStatus ?? ""}\n${shortstat ?? ""}`.trim(), GIT_CONTEXT_MAX_CHARS));
	}
	const untracked = runGit(cwd, ["ls-files", "--others", "--exclude-standard"]);
	if (untracked) pieces.push(redactAndCap(`Untracked files:\n${untracked}`, 1_000));
	if (level !== "full") {
		return pieces.length
			? escapeRepositoryText(`Changed files:\n${pieces.join("\n\n")}`)
			: escapeRepositoryText("Working tree has no changes against HEAD.");
	}
	const patch = runGit(cwd, ["diff", "HEAD"]);
	if (patch) pieces.push(redactAndCap(patch, GIT_CONTEXT_MAX_CHARS));
	return escapeRepositoryText(pieces.length ? `Repository changes:\n${pieces.join("\n\n")}` : "Working tree has no changes against HEAD.");
};

export type ConsultationParams = {
	draft?: string;
	question?: string;
	followUpTo?: string;
	gitContext?: string;
};

export const buildUserMessage = (ctx: ExtensionToolContext, params: ConsultationParams): string => {
	const pieces: string[] = [];
	const conversation = renderConversation(conversationEntries(ctx));
	pieces.push(
		conversation
			? `Recent conversation (redacted):\n\n${conversation}`
			: "No conversation history is available for this consultation.",
	);
	pieces.push(gitContextBlock(ctx, params.gitContext ?? "summary"));
	if (params.draft?.trim()) {
		pieces.push(`<draft note="${DRAFT_NOTE}">\n${redactAndCap(params.draft.trim(), 8_192)}\n</draft>`);
	}
	if (params.question?.trim()) {
		pieces.push(`Question: ${redactSecrets(params.question.trim())}`);
	} else {
		pieces.push("Provide your second opinion now.");
	}
	return pieces.join("\n\n");
};

export const followUpUserMessage = (cached: string, question: string): string =>
	`${cached}\n\nFollow-up question: ${redactSecrets(question.trim())}`;
