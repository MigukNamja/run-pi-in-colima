#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const assert = process.getBuiltinModule("node:assert/strict");

const CHUNKS = ["dist", "bundle", "chunks"];
const TUI = ["dist", "modes", "interactive", "tui-renderer.js"];
const CHUNK_HINT = "this.theme.codeBlock(";
const SNAP = "__sandcastleClipboardSnapshot";
const COPY_CALL = "await copyToClipboard(text);";
const REMEDY =
	"pi's renderer changed shape — re-derive the anchors in tui-run/src/pipatch-cli.mjs against the installed pi and update the payload in the same commit";

class Refusal extends Error {
	constructor(message) {
		assert(typeof message === "string" && message.length > 0, `the refusal carries ${JSON.stringify(message)} as the reason the build stops, and the entry prints it after "pipatch: " — an empty or non-text reason fails the image with a bare line and no cause`);
		super(message);
		this.name = "Refusal";
		assert(this instanceof Refusal, `the refusal built from ${JSON.stringify(message)} came back as ${JSON.stringify(this?.name)} rather than a Refusal, and the entry recognises it by type before it prints "pipatch: " — anything else reaches the operator as an unexplained throw and skips the restoration line`);
	}
}

function die(message) {
	assert(typeof message === "string", `die was handed ${JSON.stringify(message)} as the reason the build stops, and the refusal's message is interpolated into a "pipatch: " line — a caller handing it an Error prints "[object Object]" and the operator gets a line with no cause to act on`);
	assert(message.length > 0, `die was handed ${JSON.stringify(message)} as the reason the build stops, and it prints nothing else at all — an empty reason fails the image with a bare "pipatch: " line and no cause`);
	throw new Refusal(message);
}


function occurrences(haystack, needle) {
	assert(needle.length > 0, `occurrences was handed ${JSON.stringify(needle)} as the anchor to count in ${haystack.length} characters of source, and split("") cuts between every character — every file would read as carrying the anchor thousands of times and patchText would die on the count instead of patching it once`);
	const found = haystack.split(needle).length - 1;
	assert(found * needle.length <= haystack.length, `occurrences counted ${found} copies of the ${needle.length}-character anchor inside ${haystack.length} characters of source, and ${found} copies need at least ${found * needle.length} characters of room — a count that needs more room than the text holds is counting one match twice, and patchText reads exactly 1 as "patch here" and would leave the other copy in place`);
	return found;
}

function readText(file) {
	assert(typeof file === "string" && file.length > 0, `readText was handed ${JSON.stringify(file)} as the file to read, and existsSync below throws a TypeError on a value that is not a path — the operator gets a node stack trace instead of the "does not look like an installed pi package" line that names the --root`);
	if (!existsSync(file)) die(`${file} is missing — the --root does not look like an installed pi package`);
	try {
		return readFileSync(file, "utf8");
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		assert(reason.length > 0, `readText could not read ${file} and has ${JSON.stringify(reason)} to tell the operator why, and die prints exactly that reason — an empty one fails the image build with "cannot read ${file}: " and no cause`);
		die(`cannot read ${file}: ${reason}`);
	}
}

function chunkFile(root) {
	assert(root.length > 0, `chunkFile was handed ${JSON.stringify(root)} as the installed package to scan, and join("", "dist", "bundle", "chunks") is a relative path — the scan would run against the tree the process is standing in and pick a chunk out of the workspace rather than the --root the operator named`);
	const dir = join(root, ...CHUNKS);
	if (!existsSync(dir)) die(`${dir} is missing — the --root does not look like an installed pi package`);
	const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
	const hits = files.filter((f) => readText(join(dir, f)).includes(CHUNK_HINT));
	if (hits.length !== 1) {
		die(`${hits.length} bundle chunk(s) carry ${CHUNK_HINT} in ${dir} (expected exactly 1) — ${REMEDY}`);
	}
	const picked = join(dir, hits[0]);
	assert(existsSync(picked), `chunkFile picked ${picked} as the one bundle chunk in ${dir} carrying ${CHUNK_HINT}, and verify imports that exact path to render its sample block — a path that is gone by then fails the build with a module-not-found out of the loader instead of the remedy above`);
	return picked;
}

function describeLoaded(value) {
	assert(value === undefined || typeof value === "object", `describeLoaded was handed a value of type ${typeof value} as the loader's stage or the imported namespace a refusal message names, and the JSON.stringify below renders it into that name — anything else puts the wrong shape in front of the operator instead of the chunk's`);
	let named;
	try {
		named = JSON.stringify(value);
	} catch {
		named = undefined;
	}
	const described = typeof named === "string" && named.length > 0 ? named : "[a value JSON.stringify cannot read — reading one of its properties threw]";
	assert(typeof described === "string" && described.length > 0, `describeLoaded built ${JSON.stringify(described)} as the name the caller's refusal splices in verbatim, and the message interpolates it where the value belongs — a name that is not text or is empty leaves the operator a blank where the loader's stage or the chunk's namespace belongs`);
	return described;
}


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
	assert(typeof file === "string" && file.length > 0, `writeText was handed ${JSON.stringify(file)} as the file to write the patched source to, and writeFileSync below takes it verbatim — an empty path writes to the process's own directory and apply reports a patch that landed nowhere`);
	try {
		writeFileSync(file, text);
		return null;
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		assert(reason.length > 0, `writeText could not write ${file} and has ${JSON.stringify(reason)} to report, and refuse names that reason back to the operator above the restoration line — an empty one strands the edit with no cause`);
		return reason;
	}
}

function refuse(written, reason) {
	assert(Array.isArray(written), `refuse was handed ${JSON.stringify(written)} as the entries apply already wrote and has to put back, and the loop below writes entry.source over each one — a value that is not a list throws before the tree is restored and apply leaves the installed package half-patched`);
	assert(reason.length > 0, `refuse was handed ${JSON.stringify(reason)} as the reason the apply is being undone, and die prints it above the restoration line — an empty reason leaves the operator a bare newline where the cause belongs`);
	const stranded = [];
	for (const entry of written) if (writeText(entry.file, entry.source) !== null) stranded.push(entry.file);
	const restored = stranded.length > 0 ? `${stranded.join(", ")} could not be written back` : "every file this apply wrote is back to its original bytes";
	die(`${reason}\n${restored}`);
}

function checkSyntax(file) {
	assert(file.length > 0, `checkSyntax was handed ${JSON.stringify(file)} to parse-check, and spawnSync passes it to node as the file to check — an empty path leaves node checking nothing and apply refuses a file nobody patched`);
	const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	const failure = r.status === 0 ? null : r.stderr || r.stdout;
	assert(typeof failure === "string" || failure === null, `checkSyntax ran node --check on ${file} and read ${JSON.stringify(failure)} back out of the process, and apply rolls the whole tree back for anything that is not null — a value that is neither text nor null makes a check that never ran read as either a clean parse or a syntax error it cannot print`);
	return failure;
}

function patchText(text, file, patches) {
	assert(typeof text === "string", `patchText was handed ${JSON.stringify(text)} as the source of ${file}, and the anchor counts below are made by splitting it — a value that is not the file's text counts anchors in nothing and every patch reads as missing`);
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
		const before = out;
		out = out.replace(from, () => to);
		assert(out !== before, `patchText replaced the "${label}" anchor in ${file} and the result is byte-identical to what it replaced, which means the payload "${to}" equals the anchor it stands in for — the plan reports the file as patched while apply writes the original bytes back over it`);
		report.push([label, "patched"]);
	}
	return { out, report };
}

function patchPlanEntry(file, patches) {
	const source = readText(file);
	const { out, report } = patchText(source, file, patches);
	const patched = report.some(([, state]) => state === "patched");
	assert(patched === (source !== out), `patchPlanEntry staged ${file} as ${patched ? "patched" : "unchanged"} while its bytes went from ${source.length} to ${out.length} characters, and apply writes only the entries marked patched — the two must agree, or a file the plan says it changed is left untouched on disk`);
	assert(report.length === patches.length, `patchPlanEntry planned ${patches.length} patches for ${file} and got ${report.length} lines back, and reportPatchPlan prints exactly those lines — a plan entry that reported nothing leaves the operator no record that the file was touched at all`);
	return { file, source, out, report, patched };
}

function reportPatchPlan(results) {
	assert(Array.isArray(results), `reportPatchPlan was handed ${JSON.stringify(results)} as the staged plan entries, and the flatMap below reads the report off each one — a value that is not a list throws after apply has already written the patched files`);
	for (const [label, state] of results.flatMap(({ report }) => report)) {
		assert(state === "patched" || state === "already", `reportPatchPlan is about to print "pipatch: ${label}: ${state}", and those are the only two words the plan produces — any other state tells the operator the file was changed in a way apply never performed`);
		process.stdout.write(`pipatch: ${label}: ${state}\n`);
	}
}

function apply(root) {
	const chunk = patchPlanEntry(chunkFile(root), PATCHES);
	const tui = patchPlanEntry(join(root, ...TUI), [COPY_PATCH]);
	const staged = [chunk, tui].filter((entry) => entry.patched);
	const lengths = staged.map((entry) => entry.out.length);
	const written = [];
	for (const [i, entry] of staged.entries()) {
		assert(entry.out !== entry.source, `apply is about to write ${entry.file} because its plan marked it patched, and its bytes did not change (${lengths[i]} characters either way) — the operator is told a file was patched while the installed package keeps the fences showing`);
		const failure = writeText(entry.file, entry.out);
		if (failure !== null) refuse(written, `cannot write ${entry.file}: ${failure}`);
		written.push(entry);
	}
	for (const entry of written) {
		assert(entry.file === chunk.file || entry.file === tui.file, `apply wrote ${entry.file}, which is neither of the two files the plan staged (${chunk.file}, ${tui.file}) — a file outside the plan is patched in the installed package and never reported`);
		const failure = checkSyntax(entry.file);
		if (failure !== null) refuse(written, `${entry.file} no longer parses after patching:\n${failure}`);
	}
	reportPatchPlan([chunk, tui]);
	return 0;
}

function rootFrom(argv) {
	assert(Array.isArray(argv), `rootFrom was handed ${JSON.stringify(argv)} as the arguments after the command, and indexOf reads them positionally — a value that is not a list throws before the usage line the operator needs`);
	const i = argv.indexOf("--root");
	if (i === -1 || !argv[i + 1]) die("usage: pipatch <apply|verify> --root <installed pi package directory>");
	const root = argv[i + 1];
	assert(typeof root === "string" && root.length > 0, `rootFrom read ${JSON.stringify(root)} as the --root value, and chunkFile joins it with dist/bundle/chunks to find the bundle — an empty root makes that join relative and scans the tree the process is standing in`);
	return root;
}


async function pipatchMain(argv) {
	assert(Array.isArray(argv), `pipatchMain was handed ${JSON.stringify(argv)} as the arguments after the command name, and it destructures the subcommand off the front — a value that is not a list makes the command undefined and every invocation reads as unknown`);
	const [command, ...rest] = argv;
	assert(typeof command === "string" || command === undefined, `pipatchMain read ${JSON.stringify(command)} as the subcommand, and it compares that against "apply" and "verify" — anything else falls through to the unknown-command refusal naming a value the operator never typed`);
	const root = rootFrom(rest);
	if (!existsSync(join(root, "package.json"))) die(`${root}/package.json is missing — ${root} is not an installed pi package`);
	if (command === "apply") {
		const status = apply(root);
		assert(Number.isInteger(status), `apply finished and reported ${JSON.stringify(status)} as the exit status, and the entry hands that number to process.exit — a non-integer status exits with a code the shell reads as something else`);
		return status;
	}
	if (command === "verify") {
		const result = await verify(root);
		if (!result.ok) die(result.detail);
		process.stdout.write("pipatch: verify: fences hidden, indent default empty, selection copy hooked\n");
		return 0;
	}
	die(`unknown command ${JSON.stringify(command ?? "")} — expected apply or verify`);
}

if (process.argv[1] && /pipatch(-cli)?\.mjs$/.test(process.argv[1])) {
	try {
		process.exit(await pipatchMain(process.argv.slice(2)));
	} catch (e) {
		if (!(e instanceof Refusal)) throw e;
		process.stderr.write(`pipatch: ${e.message}\n`);
		process.exit(1);
	}
}
