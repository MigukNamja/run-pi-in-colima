import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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

export { Refusal };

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

export { COPY_CALL, REMEDY, SNAP, TUI, assert, chunkFile, describeLoaded, die, occurrences, readText };
