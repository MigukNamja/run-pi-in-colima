import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { COPY_CALL, REMEDY, SNAP, TUI, chunkFile, occurrences, readText } from "./pipatch-shared.mjs";

function stripAnsi(text) {
	return text.replace(/\u001b\[[0-9;]*m/g, "");
}

const SAMPLE = "```zsh\nrm -rf /tmp/pipatch-sample\n```";
const SAMPLE_LINE = "rm -rf /tmp/pipatch-sample";
const NARROW = "```sh\nprintf '%s\\n' a b c d e f g h i j k l m n o p q r s t u v w x y z\n```";
const PANE_WIDTH = 80;
const NARROW_WIDTH = 24;
const VERIFY_OK = Object.freeze({ ok: true, detail: "" });
const NOT_GATHERED = Object.freeze({});

function refusal(detail) {
	return { ok: false, detail };
}

async function importChunk(chunk) {
	try {
		return { value: await import(pathToFileURL(chunk).href) };
	} catch (err) {
		return { error: err instanceof Error ? err.stack || err.message : String(err) };
	}
}

function prepareTheme(mod) {
	try {
		mod.initTheme();
		const theme = { ...mod.getMarkdownTheme() };
		if (typeof theme.highlightCode !== "function") delete theme.highlightCode;
		delete theme.codeBlockIndent;
		return { value: theme };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}

function renderSample(mod, theme, width, text) {
	try {
		return { plain: new mod.Markdown(text, 0, 0, theme, (t) => t, {}).render(width).map(stripAnsi) };
	} catch (err) {
		return { error: err instanceof Error ? err.stack || err.message : String(err) };
	}
}

function renderSamples(mod, theme) {
	return {
		[PANE_WIDTH]: renderSample(mod, theme, PANE_WIDTH, SAMPLE),
		[NARROW_WIDTH]: renderSample(mod, theme, NARROW_WIDTH, NARROW),
	};
}

async function gatherVerifyContext(root) {
	const chunk = chunkFile(root);
	const tui = join(root, ...TUI);
	const tuiText = readText(tui);
	const imported = await importChunk(chunk);
	const prepared = imported.value ? prepareTheme(imported.value) : NOT_GATHERED;
	const rendered = prepared.value ? renderSamples(imported.value, prepared.value) : NOT_GATHERED;
	return { chunk, tui, tuiText, imported, prepared, rendered };
}

function checkSelectionCopyHook({ tui, tuiText }) {
	return occurrences(tuiText, SNAP) === 1 && occurrences(tuiText, COPY_CALL) === 0
		? VERIFY_OK
		: refusal(`${tui} does not carry the selection copy hook — apply did not run, or a later step rewrote it`);
}

function checkChunkImports({ chunk, imported }) {
	return imported.value ? VERIFY_OK : refusal(`cannot import ${chunk} to render a sample code block: ${imported.error}`);
}

function checkRendererExports({ chunk, imported }) {
	const mod = imported.value;
	return typeof mod?.Markdown === "function" && typeof mod?.getMarkdownTheme === "function"
		? VERIFY_OK
		: refusal(`${chunk} exports no Markdown/getMarkdownTheme — ${REMEDY}`);
}

function checkThemeReady({ prepared }) {
	return prepared.value ? VERIFY_OK : refusal(`cannot initialize the markdown theme to render a sample block: ${prepared.error}`);
}

function checkPaneWidthRender({ rendered }) {
	const at = rendered[PANE_WIDTH];
	if (at.error) return refusal(`rendering at width ${PANE_WIDTH} threw: ${at.error}`);
	if (at.plain.some((line) => line.includes("```") || line !== line.trimStart())) {
		return refusal(`rendered output at width ${PANE_WIDTH} still shows a fence row or a leading indent:\n${at.plain.join("\n")}`);
	}
	return at.plain.some((line) => line.trimEnd() === SAMPLE_LINE)
		? VERIFY_OK
		: refusal(`rendered output at width ${PANE_WIDTH} lost the code line ${JSON.stringify(SAMPLE_LINE)}:\n${at.plain.join("\n")}`);
}

function checkNarrowRender({ rendered }) {
	const at = rendered[NARROW_WIDTH];
	if (at.error) return refusal(`rendering at width ${NARROW_WIDTH} threw: ${at.error}`);
	return at.plain.every((line) => !line.includes("```"))
		? VERIFY_OK
		: refusal(`rendered output at width ${NARROW_WIDTH} still shows a fence row or a leading indent:\n${at.plain.join("\n")}`);
}

const VERIFY_CHECKS = [
	{ name: "selection copy hook", check: checkSelectionCopyHook },
	{ name: "bundle chunk imports", check: checkChunkImports },
	{ name: "renderer exports", check: checkRendererExports },
	{ name: "markdown theme initializes", check: checkThemeReady },
	{ name: "pane-width render hides fences and indent", check: checkPaneWidthRender },
	{ name: "narrow render hides fences", check: checkNarrowRender },
];

async function verify(root) {
	const ctx = await gatherVerifyContext(root);
	for (const { check } of VERIFY_CHECKS) {
		const result = check(ctx);
		if (!result.ok) return result;
	}
	return VERIFY_OK;
}

export { verify, VERIFY_CHECKS };
