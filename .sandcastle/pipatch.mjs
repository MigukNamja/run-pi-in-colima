#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CHUNKS = ["dist", "bundle", "chunks"];
const TUI = ["dist", "modes", "interactive", "tui-renderer.js"];
const CHUNK_HINT = "this.theme.codeBlock(";
const SNAP = "__sandcastleClipboardSnapshot";
const COPY_CALL = "await copyToClipboard(text);";
const REMEDY =
	"pi's renderer changed shape — re-derive the anchors in tui-run/src/pipatch-cli.mjs against the installed pi and update the payload in the same commit";

function die(message) {
	process.stderr.write(`pipatch: ${message}\n`);
	process.exit(1);
}

function occurrences(haystack, needle) {
	return haystack.split(needle).length - 1;
}

function readText(file) {
	if (!existsSync(file)) die(`${file} is missing — the --root does not look like an installed pi package`);
	try {
		return readFileSync(file, "utf8");
	} catch (err) {
		return die(`cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
	}
}

function chunkFile(root) {
	const dir = join(root, ...CHUNKS);
	if (!existsSync(dir)) die(`${dir} is missing — the --root does not look like an installed pi package`);
	const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
	const hits = files.filter((f) => readText(join(dir, f)).includes(CHUNK_HINT));
	if (hits.length !== 1) {
		die(`${hits.length} bundle chunk(s) carry ${CHUNK_HINT} in ${dir} (expected exactly 1) — ${REMEDY}`);
	}
	return join(dir, hits[0]);
}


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


const OPEN_FENCE = 'if(lines.push(this.theme.codeBlockBorder(`\\`\\`\\`${token.lang||""}`)),this.theme.highlightCode){';
const OPEN_FENCE_PATCH = "if(this.theme.highlightCode){";
const CLOSE_FENCE = 'lines.push(this.theme.codeBlockBorder("```")),';
const INDENT = 'let indent=this.theme.codeBlockIndent??"  ";';
const INDENT_PATCH = 'let indent=this.theme.codeBlockIndent??"";';
const COPY_CALL_PATCH = `const snap = globalThis.${SNAP};\n                    await copyToClipboard(typeof snap === "function" ? (snap(text) ?? text) : text);`;

const PATCHES = [
	{
		label: "code block open fence",
		from: OPEN_FENCE,
		to: OPEN_FENCE_PATCH,
		applied: (text) => !text.includes(OPEN_FENCE) && text.includes(OPEN_FENCE_PATCH),
	},
	{
		label: "code block close fence",
		from: CLOSE_FENCE,
		to: "",
		applied: (text) => !text.includes(CLOSE_FENCE) && text.includes(OPEN_FENCE_PATCH),
	},
	{
		label: "code block indent default",
		from: INDENT,
		to: INDENT_PATCH,
		applied: (text) => !text.includes(INDENT) && text.includes(INDENT_PATCH),
	},
];

const COPY_PATCH = {
	label: "selection copy hook",
	from: COPY_CALL,
	to: COPY_CALL_PATCH,
	applied: (text) => !text.includes(COPY_CALL) && text.includes(SNAP),
};

function writeText(file, text) {
	try {
		writeFileSync(file, text);
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

function refuse(written, reason) {
	const stranded = [];
	for (const entry of written) if (writeText(entry.file, entry.source) !== null) stranded.push(entry.file);
	const restored = stranded.length > 0 ? `${stranded.join(", ")} could not be written back` : "every file this apply wrote is back to its original bytes";
	die(`${reason}\n${restored}`);
}

function checkSyntax(file) {
	const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	return r.status === 0 ? null : r.stderr || r.stdout;
}

function patchText(text, file, patches) {
	const report = [];
	let out = text;
	for (const { label, from, to, applied } of patches) {
		const found = occurrences(out, from);
		if (found === 0 && applied(text)) {
			report.push([label, "already"]);
			continue;
		}
		if (found !== 1) {
			die(`${label}: expected exactly 1 occurrence in ${file}, found ${found} — ${REMEDY}`);
		}
		out = out.replace(from, () => to);
		report.push([label, "patched"]);
	}
	return { out, report };
}

function patchPlanEntry(file, patches) {
	const source = readText(file);
	const { out, report } = patchText(source, file, patches);
	return { file, source, out, report, patched: report.some(([, state]) => state === "patched") };
}

function reportPatchPlan(results) {
	for (const [label, state] of results.flatMap(({ report }) => report)) {
		process.stdout.write(`pipatch: ${label}: ${state}\n`);
	}
}

function apply(root) {
	const chunk = patchPlanEntry(chunkFile(root), PATCHES);
	const tui = patchPlanEntry(join(root, ...TUI), [COPY_PATCH]);
	const staged = [chunk, tui].filter((entry) => entry.patched);
	const written = [];
	for (const entry of staged) {
		const failure = writeText(entry.file, entry.out);
		if (failure !== null) refuse(written, `cannot write ${entry.file}: ${failure}`);
		written.push(entry);
	}
	for (const entry of written) {
		const failure = checkSyntax(entry.file);
		if (failure !== null) refuse(written, `${entry.file} no longer parses after patching:\n${failure}`);
	}
	reportPatchPlan([chunk, tui]);
	return 0;
}

function rootFrom(argv) {
	const i = argv.indexOf("--root");
	if (i === -1 || !argv[i + 1]) die("usage: pipatch <apply|verify> --root <installed pi package directory>");
	return argv[i + 1];
}


if (process.argv[1] && /pipatch(-cli)?\.mjs$/.test(process.argv[1])) {
	const [, , command, ...rest] = process.argv;
	const root = rootFrom(rest);
	if (!existsSync(join(root, "package.json"))) die(`${root}/package.json is missing — ${root} is not an installed pi package`);
	if (command === "apply") process.exit(apply(root));
	if (command === "verify") {
		const result = await verify(root);
		if (!result.ok) die(result.detail);
		process.stdout.write("pipatch: verify: fences hidden, indent default empty, selection copy hooked\n");
		process.exit(0);
	}
	die(`unknown command ${JSON.stringify(command ?? "")} — expected apply or verify`);
}
