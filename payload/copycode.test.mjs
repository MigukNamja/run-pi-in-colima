import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tsxSkipOption } from "../harness/lib/tsx-runtime.mjs";
import { spawnBackstopMs } from "../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXT = join(ROOT, ".sandcastle", ".pi", "extensions", "copy-code.ts");
const TUI = join(ROOT, ".sandcastle", "tui-setup.mts");
const CHILD = join(ROOT, "harness", "fixtures", "copycode-child.mjs");

const tsxSkip = tsxSkipOption();


test("the extension ships in the synced dir and registers /copycode plus the alt+c shortcut", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /export default function \(pi: ExtensionAPI\)/, "a default factory — the only surface pi consumes");
	assert.match(src, /registerCommand\("copycode"/, "the command registers as /copycode");
	assert.match(src, /description: "Copy a code block verbatim/, "the description names the verbatim promise");
	assert.match(
		src,
		/registerShortcut\("alt\+c", \{\s*description: "Copy the newest code block verbatim/,
		"alt+c is the drag-free path: a legacy terminal cannot deliver ctrl+shift+c to the app (xterm/kitty/ghostty bind it to their own copy), so the reliable key is an alt combo",
	);
});

test("the selection snapshot installs on the session events and reads the live branch at copy time", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /export const SNAPSHOT_GLOBAL = "__sandcastleClipboardSnapshot"/, "the global pi's patched renderer calls is named once, in code");
	for (const event of ["session_start", "input"]) {
		assert.match(src, new RegExp(`pi\\.on\\("${event}"`), `the snapshot re-installs on ${event} — a stale ctx would snap against another session's blocks`);
	}
	assert.match(src, /export function snapSelectionToSource\(/, "the matcher is exported for the harness matrix");
	assert.ok(!src.includes("await import("), "no dynamic-import fallback that would defer the failure to first invocation");
});

test("copyToClipboard is a static VALUE import guarded at factory time — a moved export dies loudly at load (A5)", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(
		src,
		/^import \{ copyToClipboard, type ExtensionAPI \} from "@earendil-works\/pi-coding-agent";$/m,
		"the static value import pins the loud-failure contract",
	);
	assert.ok(!src.includes("await import("), "no dynamic-import fallback that would defer the failure to first invocation");
	assert.match(src, /if \(typeof copyToClipboard !== "function"\) \{/, "the factory guards the degraded import");
	assert.match(src, /throw new Error\(\s*"@earendil-works\/pi-coding-agent did not export copyToClipboard/, "the guard's error names the drift");
});

test("the success notify says sent-to-terminal, never copied — emission is not delivery", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /Sent \$\{block\.split\("\\n"\)\.length\} line\(s\) to the terminal clipboard/, "OSC 52 cannot be verified; the notify must not overclaim");
	assert.match(src, /ctx\.ui\.notify\(`Clipboard write failed: /, "a thrown clipboard error surfaces as an error notify");
});

test("the sync target is user-scope: the start-time stage copies the extensions dir to the agent dir at container start", () => {
	const tui = readFileSync(TUI, "utf8");
	assert.match(tui, /cp -a \/home\/agent\/workspace\/\.sandcastle\/\.pi\/extensions \/home\/agent\/\.pi\/agent\/extensions/, "the sync copies the whole dir; copy-code.ts rides it with no plumbing change");
});

test("the pane's settings put message text and code on column 0 — the copy path cannot fix a gutter it does not render", () => {
	const settings = JSON.parse(readFileSync(join(ROOT, ".sandcastle", ".pi", "agent", "settings.json"), "utf8"));
	assert.equal(settings.outputPad, 0, "pi renders every message body through new Markdown(text, outputPad, ...); a 1-column gutter survives into the clipboard and breaks a shebang's column 0 (#258)");
	assert.equal(settings.markdown?.codeBlockIndent, "", "the code block's own indent is a separate indent from the gutter; both must be empty");
	const tui = readFileSync(TUI, "utf8");
	assert.match(tui, /cp -f \/home\/agent\/workspace\/\.sandcastle\/\.pi\/agent\/settings\.json \/home\/agent\/\.pi\/agent\/settings\.json/, "the setting reaches the container through the start-time stage copy, so it needs no image rebuild — but it does need that copy to stay");});


test("parser + handler + snapshot matrix against the real extension bytes", { skip: tsxSkip }, () => {
	const r = spawnSync(process.execPath, ["--import", "tsx", CHILD], {
		encoding: "utf8",
		cwd: ROOT,
		env: {
			...process.env,
			NODE_PATH: join(ROOT, "harness", "fixtures", "copycode-stub-node-modules"),
		},
		timeout: spawnBackstopMs(),
	});
	assert.equal(r.status, 0, `child failed (${r.status}):\n${r.stderr}`);
	assert.match(r.stdout, /COPYCODE-CHILD-OK/, "the harness ran to completion");
});
