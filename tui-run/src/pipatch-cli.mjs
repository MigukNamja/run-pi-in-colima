#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { COPY_CALL, REMEDY, SNAP, TUI, Refusal, assert, chunkFile, die, occurrences, readText } from "./pipatch-shared.mjs";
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

export { verify, VERIFY_CHECKS };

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
