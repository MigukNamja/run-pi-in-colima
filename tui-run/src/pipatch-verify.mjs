import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { COPY_CALL, REMEDY, SNAP, TUI, assert, chunkFile, describeLoaded, occurrences, readText } from "./pipatch-shared.mjs";

function stripAnsi(text) {
	assert(typeof text === "string", `stripAnsi was handed ${JSON.stringify(text)} as one row of the rendered sample, and Markdown.render().map(stripAnsi) feeds it every row pi produced — a row that is not text throws inside renderSample's try, and a render pi completed is reported as a render that threw`);
	const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
	assert(plain.length <= text.length, `stripAnsi turned ${text.length} characters of the rendered row into ${plain.length}, and the replace below only deletes SGR sequences — a longer result means the pattern inserted text, and the row comparisons below read a line that was never rendered`);
	return plain;
}

const SAMPLE = "```zsh\nrm -rf /tmp/pipatch-sample\n```";
const SAMPLE_LINE = "rm -rf /tmp/pipatch-sample";
const NARROW = "```sh\nprintf '%s\\n' a b c d e f g h i j k l m n o p q r s t u v w x y z\n```";
const PANE_WIDTH = 80;
const NARROW_WIDTH = 24;
const VERIFY_OK = Object.freeze({ ok: true, detail: "" });
const NOT_GATHERED = Object.freeze({});

function refusal(detail) {
	assert(typeof detail === "string", `refusal was handed ${JSON.stringify(detail)} as the reason a verify check failed, and the CLI prints result.detail and exits 1 — a caller handing it an Error prints "[object Object]" where the remedy belongs`);
	assert(detail.length > 0, `refusal was handed ${JSON.stringify(detail)} as the reason a verify check failed, and verify returns this to the CLI verbatim — an empty detail makes a check that failed exit 1 without printing a cause`);
	return { ok: false, detail };
}

async function importChunk(chunk) {
	assert(typeof chunk === "string" && chunk.length > 0, `importChunk was handed ${JSON.stringify(chunk)} as the bundle chunk to load, and pathToFileURL below turns it into the file URL node imports — a value that is not a path is reported as an import failure of a chunk that was never named`);
	try {
		return { value: await import(pathToFileURL(chunk).href) };
	} catch (err) {
		const reason = err instanceof Error ? err.stack || err.message : String(err);
		assert(reason.length > 0, `importChunk could not import ${chunk} and has ${JSON.stringify(reason)} to report, and checkChunkImports hands that string to the operator verbatim — an empty one refuses the image with "cannot import ${chunk}: " and no cause`);
		return { error: reason };
	}
}

function prepareTheme(mod) {
	assert(typeof mod === "object", `prepareTheme was handed ${describeLoaded(mod)} as the namespace the imported bundle chunk exposes, and initTheme() and getMarkdownTheme() below are called on it — anything else is reported as a theme that failed to initialize instead of naming the chunk`);
	try {
		mod.initTheme();
		const theme = { ...mod.getMarkdownTheme() };
		if (typeof theme.highlightCode !== "function") delete theme.highlightCode;
		delete theme.codeBlockIndent;
		return { value: theme };
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		assert(reason.length > 0, `prepareTheme could not initialize the markdown theme for the sample block and has ${JSON.stringify(reason)} to report, and checkThemeReady hands that string to the operator verbatim — an empty one refuses the image with "cannot initialize the markdown theme: " and no cause`);
		return { error: reason };
	}
}

function renderSample(mod, theme, width, text) {
	assert(typeof theme === "object", `renderSample was asked to render the sample code block at width ${width} under ${JSON.stringify(theme)} as the markdown theme, and Markdown.render reads the fence and indent defaults off it — a value that is not a theme throws inside the try and the row checks below never see the render`);
	try {
		return { plain: new mod.Markdown(text, 0, 0, theme, (t) => t, {}).render(width).map(stripAnsi) };
	} catch (err) {
		const reason = err instanceof Error ? err.stack || err.message : String(err);
		assert(reason.length > 0, `renderSample could not render ${JSON.stringify(text)} at width ${width} and has ${JSON.stringify(reason)} to report, and checkPaneWidthRender hands that string to the operator verbatim — an empty one refuses the image with "rendering at width ${width} threw: " and no cause`);
		return { error: reason };
	}
}

function renderSamples(mod, theme) {
	const byWidth = {
		[PANE_WIDTH]: renderSample(mod, theme, PANE_WIDTH, SAMPLE),
		[NARROW_WIDTH]: renderSample(mod, theme, NARROW_WIDTH, NARROW),
	};
	assert(Object.keys(byWidth).length === 2, `renderSamples rendered the sample at ${Object.keys(byWidth).join(", ")}, and checkPaneWidthRender and checkNarrowRender index rendered[PANE_WIDTH] and rendered[NARROW_WIDTH] — a width that never rendered leaves a check reading a row that is not there`);
	assert(byWidth[PANE_WIDTH] !== byWidth[NARROW_WIDTH], `renderSamples handed the same render result to both widths (${JSON.stringify(byWidth[PANE_WIDTH])}), and the narrow check exists to prove the block survives a 24-column pane — one shared result lets the wide render answer for the narrow one`);
	return byWidth;
}

async function gatherVerifyContext(root) {
	const chunk = chunkFile(root);
	const tui = join(root, ...TUI);
	const tuiText = readText(tui);
	const imported = await importChunk(chunk);
	const prepared = imported.value ? prepareTheme(imported.value) : NOT_GATHERED;
	const rendered = prepared.value ? renderSamples(imported.value, prepared.value) : NOT_GATHERED;
	assert(typeof imported.value === "object" || typeof imported.error === "string", `gatherVerifyContext imported ${chunk} and got ${describeLoaded(imported)} back from the loader, and every check below reads the namespace or the reason off it — a stage that carries neither lets checkChunkImports bless a chunk that never loaded`);
	assert(rendered === NOT_GATHERED || typeof prepared.value === "object", `gatherVerifyContext rendered the samples from ${JSON.stringify(prepared)} as the theme it prepared, and the render is only meaningful once initTheme has run — a render sitting on a theme that failed to initialize compares rows the renderer never styled`);
	return { chunk, tui, tuiText, imported, prepared, rendered };
}

function checkSelectionCopyHook({ tui, tuiText }) {
	assert(typeof tuiText === "string", `the selection copy hook check was handed ${JSON.stringify(tuiText)} as the source of ${tui}, and occurrences below counts the snapshot anchor in it — a value that is not the file's text throws a TypeError instead of refusing an apply that never ran`);
	assert(typeof tui === "string" && tui.length > 0, `the selection copy hook check was handed ${JSON.stringify(tui)} as the renderer apply patched, and it is the only file the refusal names — a context without it refuses with "undefined does not carry the selection copy hook"`);
	return occurrences(tuiText, SNAP) === 1 && occurrences(tuiText, COPY_CALL) === 0
		? VERIFY_OK
		: refusal(`${tui} does not carry the selection copy hook — apply did not run, or a later step rewrote it`);
}

function checkChunkImports({ chunk, imported }) {
	assert(typeof chunk === "string" && chunk.length > 0, `the bundle chunk import check was handed ${JSON.stringify(chunk)} as the chunk that has to load, and it is the path the refusal names — a context without it refuses with "cannot import undefined" and no chunk to look at`);
	assert(typeof imported.value === "object" || typeof imported.error === "string", `the bundle chunk import check was handed ${describeLoaded(imported)} from the loader for ${chunk}, and it reads either the namespace or the reason off it — a stage carrying neither is falsy, so a chunk that never loaded would be blessed`);
	return imported.value ? VERIFY_OK : refusal(`cannot import ${chunk} to render a sample code block: ${imported.error}`);
}

function checkRendererExports({ chunk, imported }) {
	const mod = imported.value;
	assert(typeof chunk === "string" && chunk.length > 0, `the renderer export check was handed ${JSON.stringify(chunk)} as the chunk that has to export Markdown and getMarkdownTheme, and it is the path the refusal names — a context without it points the operator at the remedy for a chunk that was never named`);
	assert(typeof mod === "object", `the renderer export check was handed ${describeLoaded(mod)} as the namespace ${chunk} imported, and Markdown and getMarkdownTheme are read off it below — anything else refuses with the anchor remedy even though the chunk loaded and exported nothing`);
	return typeof mod?.Markdown === "function" && typeof mod?.getMarkdownTheme === "function"
		? VERIFY_OK
		: refusal(`${chunk} exports no Markdown/getMarkdownTheme — ${REMEDY}`);
}

function checkThemeReady({ prepared }) {
	assert(typeof prepared === "object", `the theme check was handed ${JSON.stringify(prepared)} as the theme prepareTheme produced, and it reads the theme or the reason off it — a value that is not a stage refuses with "cannot initialize the markdown theme: undefined"`);
	assert(typeof prepared.value === "object" || typeof prepared.error === "string", `the theme check was handed ${JSON.stringify(prepared)} and reads value or error off it, and a stage carrying neither is falsy — a theme that never initialized would be blessed and the render checks would then compare rows from a renderer with no theme`);
	return prepared.value ? VERIFY_OK : refusal(`cannot initialize the markdown theme to render a sample block: ${prepared.error}`);
}

function checkPaneWidthRender({ rendered }) {
	const at = rendered[PANE_WIDTH];
	assert(typeof at === "object", `the pane-width render check was handed ${JSON.stringify(at)} for width ${PANE_WIDTH}, and the rows below are read off it — a context that never rendered the sample makes this check throw a TypeError instead of refusing`);
	if (at.error) return refusal(`rendering at width ${PANE_WIDTH} threw: ${at.error}`);
	assert(Array.isArray(at.plain), `the pane-width render check read ${JSON.stringify(at.plain)} out of the width ${PANE_WIDTH} render after it reported no error, and the fence and indent tests run .some over those rows — a render with no row list reads as a code line the renderer lost`);
	if (at.plain.some((line) => line.includes("```") || line !== line.trimStart())) {
		return refusal(`rendered output at width ${PANE_WIDTH} still shows a fence row or a leading indent:\n${at.plain.join("\n")}`);
	}
	return at.plain.some((line) => line.trimEnd() === SAMPLE_LINE)
		? VERIFY_OK
		: refusal(`rendered output at width ${PANE_WIDTH} lost the code line ${JSON.stringify(SAMPLE_LINE)}:\n${at.plain.join("\n")}`);
}

function checkNarrowRender({ rendered }) {
	const at = rendered[NARROW_WIDTH];
	assert(typeof at === "object", `the narrow render check was handed ${JSON.stringify(at)} for width ${NARROW_WIDTH}, and the rows below are read off it — a context that never rendered the sample makes this check throw a TypeError instead of refusing`);
	if (at.error) return refusal(`rendering at width ${NARROW_WIDTH} threw: ${at.error}`);
	assert(Array.isArray(at.plain), `the narrow render check read ${JSON.stringify(at.plain)} out of the width ${NARROW_WIDTH} render after it reported no error, and the fence test runs .every over those rows — every() over a missing row list is true, so a render with no rows would be blessed`);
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
	assert(typeof ctx.tuiText === "string", `verify gathered ${JSON.stringify(Object.keys(ctx))} from ${root} and every check reads the renderer source out of ctx.tuiText — a context without the source text lets a check read undefined and refuse for the wrong reason`);
	for (const { name, check } of VERIFY_CHECKS) {
		const result = check(ctx);
		assert(typeof result.ok === "boolean", `the "${name}" check returned ${JSON.stringify(result.ok)} as its verdict for ${root}, and verify returns the first non-ok result straight to the CLI — a verdict that is not true or false is falsy, so a check that failed would be reported as a pass and the image would ship with the fences showing`);
		if (!result.ok) return result;
	}
	return VERIFY_OK;
}

export { verify, VERIFY_CHECKS };
