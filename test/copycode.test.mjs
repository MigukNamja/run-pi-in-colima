import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tsxSkipOption } from "./lib/tsx-runtime.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const EXT = join(ROOT, ".sandcastle", ".pi", "extensions", "copy-code.ts");
const TUI = join(ROOT, ".sandcastle", "tui.mts");
const CHILD = join(ROOT, "test", "fixtures", "copycode-child.mjs");

const tsxSkip = tsxSkipOption();


test("the extension ships in the synced dir and registers exactly /copycode", () => {
	const src = readFileSync(EXT, "utf8");
	assert.match(src, /export default function \(pi: ExtensionAPI\)/, "a default factory — the only surface pi consumes");
	assert.match(src, /registerCommand\("copycode"/, "the command registers as /copycode");
	assert.match(src, /description: "Copy a code block verbatim/, "the description names the verbatim promise");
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

test("the sync target is user-scope: tui.mts copies the extensions dir to the agent dir at container start", () => {
	const tui = readFileSync(TUI, "utf8");
	assert.match(tui, /cp -a \/home\/agent\/workspace\/\.sandcastle\/\.pi\/extensions \/home\/agent\/\.pi\/agent\/extensions/, "the sync copies the whole dir; copy-code.ts rides it with no plumbing change");
});


test("parser + handler matrix against the real extension bytes", { skip: tsxSkip }, () => {
	const r = spawnSync(process.execPath, ["--import", "tsx", CHILD], {
		encoding: "utf8",
		cwd: ROOT,
		env: {
			...process.env,
			NODE_PATH: join(ROOT, "test", "fixtures", "copycode-stub-node-modules"),
		},
		timeout: 60_000,
	});
	assert.equal(r.status, 0, `child failed (${r.status}):\n${r.stderr}`);
	assert.match(r.stdout, /COPYCODE-CHILD-OK/, "the harness ran to completion");
});
