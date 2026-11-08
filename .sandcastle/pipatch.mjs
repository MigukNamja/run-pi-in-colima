#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CHUNKS = ["dist", "bundle", "chunks"];
const TUI = ["dist", "modes", "interactive", "tui-renderer.js"];
const CHUNK_HINT = "this.theme.codeBlock(";
const OPEN_FENCE = 'if(lines.push(this.theme.codeBlockBorder(`\\`\\`\\`${token.lang||""}`)),this.theme.highlightCode){';
const OPEN_FENCE_PATCH = "if(this.theme.highlightCode){";
const CLOSE_FENCE = 'lines.push(this.theme.codeBlockBorder("```")),';
const INDENT = 'let indent=this.theme.codeBlockIndent??"  ";';
const INDENT_PATCH = 'let indent=this.theme.codeBlockIndent??"";';
const COPY_CALL = "await copyToClipboard(text);";
const SNAP = "__sandcastleClipboardSnapshot";
const COPY_CALL_PATCH = `const snap = globalThis.${SNAP};\n                    await copyToClipboard(typeof snap === "function" ? (snap(text) ?? text) : text);`;
const REMEDY =
	"pi's renderer changed shape — re-derive the anchors in tui-run/src/pipatch.mjs against the installed pi and update the payload in the same commit (ADR-0036)";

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

function writeText(file, text) {
	try {
		writeFileSync(file, text);
	} catch (err) {
		die(`cannot write ${file}: ${err instanceof Error ? err.message : String(err)}`);
	}
}

function checkSyntax(file) {
	const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
	if (r.status !== 0) die(`${file} no longer parses after patching:\n${r.stderr || r.stdout}`);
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

function apply(root) {
	const plan = [
		[chunkFile(root), PATCHES],
		[join(root, ...TUI), [COPY_PATCH]],
	];
	const report = [];
	const writes = [];
	for (const [file, patches] of plan) {
		const { out, report: r } = patchText(readText(file), file, patches);
		report.push(...r);
		if (r.some(([, state]) => state === "patched")) writes.push([file, out]);
	}
	for (const [file, out] of writes) {
		writeText(file, out);
		checkSyntax(file);
	}
	for (const [label, state] of report) process.stdout.write(`pipatch: ${label}: ${state}\n`);
	return 0;
}

function stripAnsi(text) {
	return text.replace(/\u001b\[[0-9;]*m/g, "");
}

const SAMPLE = "```zsh\nrm -rf /tmp/pipatch-sample\n```";
const SAMPLE_LINE = "rm -rf /tmp/pipatch-sample";
const NARROW = "```sh\nprintf '%s\\n' a b c d e f g h i j k l m n o p q r s t u v w x y z\n```";

async function verify(root) {
	const chunk = chunkFile(root);
	const tui = join(root, ...TUI);
	const tuiText = readText(tui);
	if (occurrences(tuiText, SNAP) !== 1 || occurrences(tuiText, COPY_CALL) !== 0) {
		die(`${tui} does not carry the selection copy hook — apply did not run, or a later step rewrote it`);
	}
	let mod;
	try {
		mod = await import(pathToFileURL(chunk).href);
	} catch (err) {
		die(`cannot import ${chunk} to render a sample code block: ${err instanceof Error ? err.stack || err.message : String(err)}`);
	}
	if (typeof mod.Markdown !== "function" || typeof mod.getMarkdownTheme !== "function") {
		die(`${chunk} exports no Markdown/getMarkdownTheme — ${REMEDY}`);
	}
	let theme;
	try {
		mod.initTheme();
		theme = { ...mod.getMarkdownTheme() };
		if (typeof theme.highlightCode !== "function") delete theme.highlightCode;
	} catch (err) {
		die(`cannot initialize the markdown theme to render a sample block: ${err instanceof Error ? err.message : String(err)}`);
	}
	delete theme.codeBlockIndent;
	for (const [width, text, bad] of [
		[80, SAMPLE, (line) => line.includes("```") || line !== line.trimStart()],
		[24, NARROW, (line) => line.includes("```")],
	]) {
		let lines;
		try {
			lines = new mod.Markdown(text, 0, 0, theme, (t) => t, {}).render(width);
		} catch (err) {
			die(`rendering at width ${width} threw: ${err instanceof Error ? err.stack || err.message : String(err)}`);
		}
		const plain = lines.map(stripAnsi);
		if (plain.some(bad)) {
			die(`rendered output at width ${width} still shows a fence row or a leading indent:\n${plain.join("\n")}`);
		}
		if (width === 80 && !plain.some((line) => line.trimEnd() === SAMPLE_LINE)) {
			die(`rendered output at width 80 lost the code line ${JSON.stringify(SAMPLE_LINE)}:\n${plain.join("\n")}`);
		}
	}
	process.stdout.write("pipatch: verify: fences hidden, indent default empty, selection copy hooked\n");
	return 0;
}

function rootFrom(argv) {
	const i = argv.indexOf("--root");
	if (i === -1 || !argv[i + 1]) die("usage: pipatch.mjs <apply|verify> --root <installed pi package directory>");
	return argv[i + 1];
}

const [, , command, ...rest] = process.argv;
const root = rootFrom(rest);
if (!existsSync(join(root, "package.json"))) die(`${root}/package.json is missing — ${root} is not an installed pi package`);
if (command === "apply") process.exit(apply(root));
if (command === "verify") process.exit(await verify(root));
die(`unknown command ${JSON.stringify(command ?? "")} — expected apply or verify`);
