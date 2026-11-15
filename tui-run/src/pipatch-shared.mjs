import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CHUNKS = ["dist", "bundle", "chunks"];
const TUI = ["dist", "modes", "interactive", "tui-renderer.js"];
const CHUNK_HINT = "this.theme.codeBlock(";
const SNAP = "__sandcastleClipboardSnapshot";
const COPY_CALL = "await copyToClipboard(text);";
const REMEDY =
	"pi's renderer changed shape — re-derive the anchors in tui-run/src/pipatch-cli.mjs against the installed pi and update the payload in the same commit (ADR-0036)";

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

export { COPY_CALL, REMEDY, SNAP, TUI, chunkFile, die, occurrences, readText };
