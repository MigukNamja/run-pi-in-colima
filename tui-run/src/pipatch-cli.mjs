#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { COPY_CALL, REMEDY, SNAP, TUI, chunkFile, die, occurrences, readText } from "./pipatch-shared.mjs";
import { verify, VERIFY_CHECKS } from "./pipatch-verify.mjs";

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

export { verify, VERIFY_CHECKS };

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
