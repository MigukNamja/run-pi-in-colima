/**
 * Ask User Question — the repo-owned questionnaire tool (#556).
 *
 * Registers `ask_user_question`: up to 4 questions, 2-4 options each, an
 * optional multiSelect, a runtime-appended "Type something." free-text row,
 * Esc-to-abandon. Dialogs ride pi's native select/input primitives — no
 * custom TUI component, no preview pane, no i18n, no RPC walker, no external
 * editor, no event bus, no config file. A stale `preview` field is accepted
 * and ignored. Headless runs strip the tool (the before_agent_start
 * reconciler mirrors the npm package's hasUI conditioning, #552 census).
 */
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

const TOOL_NAME = "ask_user_question";
const MAX_QUESTIONS = 4;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 4;
const MAX_HEADER_LENGTH = 16;
const MAX_LABEL_LENGTH = 60;
const CUSTOM_ROW = "Type something.";
const RESERVED_LABELS = ["Other", CUSTOM_ROW, "Next"] as const;
const NO_INPUT = "(no input)";
const DECLINE_MESSAGE = "User declined to answer questions";
const ENVELOPE_PREFIX = "User has answered your questions:";
const ENVELOPE_SUFFIX = "You can now continue with the user's answers in mind.";
const NO_UI_MESSAGE =
	"Error: no interactive UI in this mode — the user never saw the questions. Do NOT treat this as a decline; ask the questions as plain chat text instead.";

const OptionSchema = Type.Object({
	label: Type.String({ maxLength: MAX_LABEL_LENGTH, description: "1-5 words." }),
	description: Type.String({ description: "What choosing it means." }),
	preview: Type.Optional(Type.String({ description: "Ignored." })),
});

const QuestionSchema = Type.Object({
	question: Type.String({ description: "Question text, ending in '?'." }),
	header: Type.String({ maxLength: MAX_HEADER_LENGTH, description: "Short chip." }),
	options: Type.Array(OptionSchema, { minItems: MIN_OPTIONS, maxItems: MAX_OPTIONS }),
	multiSelect: Type.Optional(Type.Boolean({ description: "true = several picks." })),
});

export const AskUserQuestionParams = Type.Object({
	questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: MAX_QUESTIONS }),
});

type OptionData = { label: string; description: string; preview?: string };
type QuestionData = { question: string; header: string; options: OptionData[]; multiSelect?: boolean };
type QuestionParams = { questions: QuestionData[] };

type Answer = {
	questionIndex: number;
	question: string;
	kind: "option" | "custom" | "multi";
	answer: string | null;
	selected?: string[];
};

type AskResult = {
	answers: Answer[];
	cancelled: boolean;
	error?: string;
};

type AskToolResult = {
	content: Array<{ type: "text"; text: string }>;
	details: AskResult;
	isError?: boolean;
};

type UiLike = {
	select(title: string, options: string[]): Promise<string | undefined>;
	input(title: string, placeholder?: string): Promise<string | undefined>;
};

function result(text: string, details: AskResult, isError = false): AskToolResult {
	return { content: [{ type: "text", text }], details, ...(isError ? { isError: true } : {}) };
}

function validate(questions: QuestionData[]): string | undefined {
	if (!Array.isArray(questions) || questions.length < 1) return "Error: at least one question is required";
	if (questions.length > MAX_QUESTIONS) return `Error: at most ${MAX_QUESTIONS} questions are allowed per invocation`;
	const seenQuestions = new Set<string>();
	for (const q of questions) {
		if (seenQuestions.has(q.question)) return "Error: question text must be unique within an invocation";
		seenQuestions.add(q.question);
		if (q.header.length > MAX_HEADER_LENGTH) return `Error: question header exceeds ${MAX_HEADER_LENGTH} chars ("${q.header}")`;
		if (!Array.isArray(q.options) || q.options.length < MIN_OPTIONS || q.options.length > MAX_OPTIONS) {
			return `Error: each question requires ${MIN_OPTIONS}-${MAX_OPTIONS} options`;
		}
		const seenLabels = new Set<string>();
		for (const o of q.options) {
			if (o.label.length > MAX_LABEL_LENGTH) return `Error: option label exceeds ${MAX_LABEL_LENGTH} chars ("${o.label}")`;
			if ((RESERVED_LABELS as readonly string[]).includes(o.label)) {
				return `Error: option label is reserved (${RESERVED_LABELS.join(", ")}) — the runtime appends the custom-answer row itself`;
			}
			if (seenLabels.has(o.label)) return "Error: option labels must be unique within a question";
			seenLabels.add(o.label);
		}
	}
	return undefined;
}

async function askSingle(ui: UiLike, index: number, q: QuestionData, answers: Answer[]): Promise<boolean> {
	const choice = await ui.select(q.question, [...q.options.map((o) => o.label), CUSTOM_ROW]);
	if (choice === undefined) return false;
	if (choice === CUSTOM_ROW) {
		const text = await ui.input(q.question);
		if (text === undefined) return false;
		answers.push({ questionIndex: index, question: q.question, kind: "custom", answer: text.trim() || NO_INPUT });
		return true;
	}
	answers.push({ questionIndex: index, question: q.question, kind: "option", answer: choice });
	return true;
}

async function askMulti(ui: UiLike, index: number, q: QuestionData, answers: Answer[]): Promise<boolean> {
	const picked = new Set<string>();
	const DONE = "✓ Done — submit selections";
	for (;;) {
		const rows = [...q.options.map((o) => `${picked.has(o.label) ? "[x]" : "[ ]"} ${o.label}`), DONE, CUSTOM_ROW];
		const choice = await ui.select(`${q.question} (multi-select: Enter toggles, Esc abandons)`, rows);
		if (choice === undefined) return false;
		if (choice === DONE) break;
		if (choice === CUSTOM_ROW) {
			const text = await ui.input(q.question);
			if (text === undefined) return false;
			if (text.trim()) picked.add(text.trim());
			continue;
		}
		const label = choice.slice(4);
		if (picked.has(label)) picked.delete(label);
		else picked.add(label);
	}
	answers.push({ questionIndex: index, question: q.question, kind: "multi", answer: null, selected: [...picked] });
	return true;
}

function envelope(answers: Answer[]): string {
	if (answers.length === 0) return DECLINE_MESSAGE;
	const segments = answers.map((a) => {
		const value = a.kind === "multi" ? (a.selected ?? []).join(", ") || NO_INPUT : (a.answer ?? NO_INPUT);
		return `"${a.question}"="${value}".`;
	});
	return `${ENVELOPE_PREFIX} ${segments.join(" ")} ${ENVELOPE_SUFFIX}`;
}

function firstTextLine(resultLike: { content?: ReadonlyArray<{ type: string; text?: string }> }): string {
	const text = resultLike.content?.find((c) => c.type === "text")?.text ?? "";
	return text.split("\n")[0] ?? "";
}

function answerValue(a: Answer | undefined): string {
	if (!a) return "not answered";
	if (a.kind === "multi") return (a.selected ?? []).join(", ") || NO_INPUT;
	return a.answer ?? NO_INPUT;
}

export function renderAskCall(args: QuestionParams | undefined, theme: Theme): Text {
	const headers = (args?.questions ?? []).map((q) => q?.header).filter(Boolean);
	const title = theme.fg("toolTitle", theme.bold("Ask"));
	return new Text(headers.length > 0 ? `${title} ${theme.fg("accent", headers.join(" · "))}` : title, 0, 0);
}

export function renderAskResult(
	resultLike: { content?: ReadonlyArray<{ type: string; text?: string }>; details?: unknown },
	args: QuestionParams | undefined,
	theme: Theme,
	options: { isError?: boolean },
): Text {
	const details = (resultLike.details ?? {}) as Partial<AskResult>;
	if (options.isError || details.error) {
		return new Text(theme.fg("error", `✗ ${firstTextLine(resultLike)}`), 0, 0);
	}
	if (details.cancelled) return new Text(theme.fg("dim", "✗ no answer"), 0, 0);
	const answers = details.answers ?? [];
	const questions = args?.questions ?? [];
	const lines = answers.map((a, i) => {
		const header = questions[a.questionIndex]?.header ?? `Q${i + 1}`;
		return `${theme.fg("success", "✓")} ${theme.fg("muted", header)} ${theme.fg("toolOutput", answerValue(a))}`;
	});
	return new Text(lines.join("\n") || theme.fg("dim", "✗ no answer"), 0, 0);
}

export function askUserQuestionTool() {
	return {
		name: TOOL_NAME,
		label: "Ask User Question",
		exposure: "model-only" as const,
		description:
			"Ask the user 1-4 questions (2-4 options each) when the request is ambiguous or needs a decision. A \"Type something.\" free-text row is appended to every question; Esc abandons. multiSelect: true allows several picks. preview is ignored. Without a UI the call errors at once — ask in chat instead.",
		promptSnippet: "Ask the user up to 4 questions (2-4 options each) when requirements are ambiguous",
		promptGuidelines: [
			"Use ask_user_question when the request is underspecified and you cannot proceed without decisions; group them into one invocation (up to 4).",
			"Options carry a 1-5 word label plus a description; multiSelect allows non-exclusive choices. The \"Type something.\" row and Esc are runtime-provided — never author reserved labels.",
		],
		parameters: AskUserQuestionParams,
		renderCall: (args: QuestionParams | undefined, theme: Theme) => renderAskCall(args, theme),
		renderResult: (
			resultLike: { content?: ReadonlyArray<{ type: string; text?: string }>; details?: unknown },
			_options: { expanded: boolean },
			theme: Theme,
			context: { args?: QuestionParams; isError?: boolean },
		) => renderAskResult(resultLike, context?.args, theme, { isError: context?.isError }),
		async execute(
			_toolCallId: string,
			params: QuestionParams,
			_signal: AbortSignal | undefined,
			_onUpdate: unknown,
			ctx: { hasUI: boolean; ui: UiLike },
		): Promise<AskToolResult> {
			if (!ctx.hasUI) return result(NO_UI_MESSAGE, { answers: [], cancelled: true, error: "no_ui" }, true);
			const problem = validate(params.questions);
			if (problem) return result(problem, { answers: [], cancelled: true, error: "invalid" }, true);
			const answers: Answer[] = [];
			for (const [index, q] of params.questions.entries()) {
				const answered = q.multiSelect
					? await askMulti(ctx.ui, index, q, answers)
					: await askSingle(ctx.ui, index, q, answers);
				if (!answered) return result(DECLINE_MESSAGE, { answers: [], cancelled: true });
			}
			return result(envelope(answers), { answers, cancelled: false });
		},
	};
}

export default function askUserQuestionExtension(pi: ExtensionAPI) {
	pi.registerTool(askUserQuestionTool());
	pi.on("before_agent_start", (_event, ctx) => {
		const active = pi.getActiveTools();
		const hasTool = active.includes(TOOL_NAME);
		if (!ctx.hasUI && hasTool) pi.setActiveTools(active.filter((n) => n !== TOOL_NAME));
		else if (ctx.hasUI && !hasTool) pi.setActiveTools([...active, TOOL_NAME]);
	});
}
