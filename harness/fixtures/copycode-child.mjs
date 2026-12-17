// Child harness for test/copycode.test.mjs (the #191 pattern: the REAL
// committed extension bytes, executed under tsx). The parent points NODE_PATH
// at test/fixtures/copycode-stub-node-modules, so the extension's runtime
// import of pi's specifier resolves to the stub — the CJS-shaped resolution
// this repo's `type: "commonjs"` produces, mirrored by NODE_PATH instead of
// pi's jiti aliases.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const EXT = new URL("../../.sandcastle/.pi/extensions/copy-code.ts", import.meta.url);
const mod = await import(EXT);

// tsx's ESM-TS interop may wrap the module (the skilltool harness's shape);
// accept either placement for the default factory and the named parser.
const ns = mod.default && typeof mod.default === "object" && "extractFencedBlocks" in mod.default ? mod.default : mod;
const ext = ns.default?.default ?? ns.default;
const { extractFencedBlocks, snapSelectionToSource, SNAPSHOT_GLOBAL } = ns;

assert.equal(typeof ext, "function", "the module exports a default factory");
assert.equal(typeof extractFencedBlocks, "function", "the module exports the parser for the unit matrix");
assert.equal(typeof snapSelectionToSource, "function", "the module exports the selection matcher for the unit matrix");
assert.equal(SNAPSHOT_GLOBAL, "__sandcastleClipboardSnapshot", "the global the patched renderer calls");

const piStub = createRequire(import.meta.url)("@earendil-works/pi-coding-agent");
assert.equal(typeof piStub.copyToClipboard, "function", "the stub the extension imports exposes the clipboard call — a renamed export fails here, not inside the extension's runtime call");

// ---------------------------------------------------------------------------
// 1. Parser matrix (A1)
// ---------------------------------------------------------------------------
const parse = (name, text, expected) => {
	assert(typeof text === "string", `the parser case ${JSON.stringify(name)} handed ${JSON.stringify(text)} to extractFencedBlocks, and it scans that text for fenced regions — a non-string yields no blocks and the case passes against an empty expectation regardless of the parser`);
	assert(Array.isArray(expected), `the parser case ${JSON.stringify(name)} expected ${JSON.stringify(expected)}, and the comparison is a deepEqual against the array of blocks the parser returns — a non-array expectation compares against a shape the parser never produces`);
	assert.deepEqual(extractFencedBlocks(text), expected, `parser: ${name}`);
};

parse("backtick basic", "```js\nlet a = 1;\n```", ["let a = 1;"]);
parse("tilde fence", "~~~\ncode\n~~~", ["code"]);
parse("tilde with info string", "~~~bash title=\"run\"\necho hi\n~~~", ["echo hi"]);
parse("info string discarded", '```ts title="x"\nlet a = 1;\n```', ["let a = 1;"]);
parse(
	"4-backtick fence keeps a 3-backtick fence as content and closes only on the 4-backtick line",
	"````\n```\ninner\n```\n````",
	["```\ninner\n```"],
);
parse("1-space indent opens and closes", " ```\nindented\n ```", ["indented"]);
parse("3-space indent opens and closes", "   ```\nindented\n   ```", ["indented"]);
parse("4-space fence does not open", "    ```\ncode\n    ```", []);
parse("4-space line inside a fence is content, not a closer", "```\nbefore\n    ```\nafter\n```", ["before\n    ```\nafter"]);
parse("wrong-char fence inside stays content", "```\ncode\n~~~\nmore\n```", ["code\n~~~\nmore"]);
parse("same char but shorter does not close a longer fence", "````\n```\ninner\n```\ntail\n````", ["```\ninner\n```\ntail"]);
parse("CRLF endings paste clean (no stray \\r)", "```\r\none\r\ntwo\r\n```\r\n", ["one\ntwo"]);
parse("text with no fences yields []", "plain prose\nno code here", []);
parse("unclosed fence still yields its lines", "```js\npartial", ["partial"]);
parse("whitespace-only block is dropped", "```\n   \n\t\n```", []);

// ---------------------------------------------------------------------------
// 2. Handler matrix (semantics, A3 warnings, transport content)
// ---------------------------------------------------------------------------
const clipboard = globalThis.__COPYCODE_CLIPBOARD__;

// The factory must touch ONLY registerCommand: one slash command, no side
// effects at load (docs/extensions.md factory contract).
const touched = [];
const registered = { registerCommand: [], registerShortcut: [], on: [] };
const PI_MEMBERS = new Set(["registerCommand", "registerShortcut", "on"]);
const pi = new Proxy(
	{},
	{
		get(_t, prop) {
			assert(typeof prop === "string", `the pi proxy was asked for ${JSON.stringify(prop)}, and the factory's registrations are compared as the list of names it read off pi — a non-string is recorded as its own text and that comparison fails against a name the factory never asked for`);
			assert(PI_MEMBERS.has(prop), `the factory reached for ${JSON.stringify(prop)} on the pi runtime, and the extension is allowed to register through the command, the shortcut and the two snapshot hooks only — a fourth call is a hook the factory contract does not promise, and the run would depend on an api no version guarantees`);
			touched.push(String(prop));
			return (...args) => {
				(registered[prop] ??= []).push(args);
			};
		},
	},
);
ext(pi);
assert.deepEqual(
	touched,
	["registerCommand", "registerShortcut", "on", "on"],
	`the factory registers a command, the shortcut, and the two snapshot hooks (touched: ${touched.join(", ")})`,
);
const command = { name: registered.registerCommand[0][0], opts: registered.registerCommand[0][1] };
assert.equal(command.name, "copycode", "the command registers as /copycode");
assert.match(command.opts.description, /verbatim/, "the description says verbatim");
const [shortcutKey, shortcutOpts] = registered.registerShortcut[0];
assert.equal(shortcutKey, "alt+c", "the shortcut key is the free alt+c");
assert.match(shortcutOpts.description, /verbatim/, "the shortcut description says verbatim");

const msg = (role, text) => {
	assert(typeof role === "string", `the session entry built for role ${JSON.stringify(role)} carries that value in its message, and the handler walks the branch looking for assistant turns — an entry whose role is not a string is skipped and the command reports a session with no blocks`);
	assert(typeof text === "string", `the session entry built for role ${JSON.stringify(role)} carries ${JSON.stringify(text)} as its text block, and the parser reads that text for fenced regions — a non-string yields no blocks and every case built on it compares against an empty branch`);
	return { type: "message", message: { role, content: [{ type: "text", text }] } };
};
let entries = [];
let notes = [];

const ctx = {
	sessionManager: { getBranch: () => entries },
	ui: { notify: (m, type) => notes.push([type, m]) },
};

async function run(args, branch) {
	assert(typeof args === "string", `the handler ran with the argument ${JSON.stringify(args)}, and it reads that string as the N-newest block to copy — a non-string is read as a block number that never parses and the run copies a different block than the case names`);
	assert(Array.isArray(branch), `the handler ran over the branch ${JSON.stringify(branch)}, and it reads that list for assistant messages — anything else throws inside the handler, which the case reads as a refusal rather than as the copy it is checking`);
	entries = branch;
	notes = [];
	clipboard.copies = [];
	await command.opts.handler(args, ctx); // must never throw (A3)
	return { notes, copies: [...clipboard.copies] };
}

const assistantWith = (text) => {
	assert(typeof text === "string", `the case built an assistant turn out of ${JSON.stringify(text)}, and the parser reads that turn's text for fenced blocks — a non-string yields no blocks and the case compares against a session that has none`);
	const entry = msg("assistant", text);
	assert(entry.type === "message" && entry.message.role === "assistant", `the case built ${JSON.stringify(entry.type)} carrying role ${JSON.stringify(entry.message.role)}, and the handler collects only assistant message entries — a turn of another shape is skipped and the command reports no blocks in a session that has them`);
	return entry;
};

let r = await run("", [msg("user", "give me a command"), assistantWith("```bash\necho one\n```"), assistantWith("```bash\necho two\n```")]);
assert.equal(r.copies.length, 1, "exactly one clipboard write");
assert.equal(r.copies[0], "echo two", "/copycode with no arg copies the NEWEST block");
assert.match(r.notes[0][1], /^Sent 1 line\(s\) to the terminal clipboard \(verbatim source\)$/, "success notify says sent-to-terminal, not copied");
assert.equal(r.notes[0][0], "info", "success notify is info");

const twoMessages = [assistantWith("```bash\necho one\n```"), assistantWith("```bash\necho two\n```")];
r = await run("2", twoMessages);
assert.equal(r.copies[0], "echo one", "/copycode 2 copies the second-newest block");
assert.match(r.notes[0][1], /2-newest block/, "the notify names the N-newest block");

r = await run("", [assistantWith("before\n```a\nA\n```\nmiddle\n```b\nB\n```\nafter")]);
assert.equal(r.copies[0], "B", "within one message, the LATER block is newest");
r = await run("2", entries);
assert.equal(r.copies[0], "A", "within one message, the earlier block is 2-newest");

r = await run("", [msg("user", "```\nUSERFENCE\n```"), assistantWith("```t\nT\n```")]);
assert.equal(r.copies[0], "T", "non-assistant messages are skipped");

r = await run("", [
	{
		type: "message",
		message: {
			role: "assistant",
			content: [
				{ type: "toolCall", name: "write", arguments: { path: "x.sh", content: "```sh\nTOOLFENCE\n```" } },
				{ type: "text", text: "```t\nT\n```" },
			],
		},
	},
]);
assert.equal(r.copies[0], "T", "tool-call content is excluded — assistant TEXT parts only");

r = await run("", [{ type: "message", message: { role: "assistant", content: "```s\nS\n```" } }]);
assert.equal(r.copies[0], "S", "legacy string content still parses");

r = await run("", [assistantWith("```bash\necho a\nprintf b\n```")]);
assert.match(r.notes[0][1], /^Sent 2 line\(s\) to the terminal clipboard/, "the notify counts lines of the copied block");
assert.equal(r.copies[0], "echo a\nprintf b", "multiline blocks copy verbatim, no fences, no indent");

r = await run("", [msg("user", "hello"), msg("assistant", "no fences at all")]);
assert.equal(r.copies.length, 0, "no clipboard write when nothing qualifies");
assert.equal(r.notes[0][0], "warning", "empty session warns");
assert.match(r.notes[0][1], /No fenced code block in this session yet/);

r = await run("99", [assistantWith("```\nonly\n```")]);
assert.equal(r.notes[0][0], "warning", "N beyond the block count warns, never throws");
assert.match(r.notes[0][1], /Only 1 code block\(s\) in this session/);

r = await run("0", [assistantWith("```\nx\n```")]);
assert.equal(r.copies.length, 0, "0 refuses without copying");
assert.match(r.notes[0][1], /Usage: \/copycode \[n\]/, "0 is refused with usage");

r = await run("abc", [assistantWith("```\nx\n```")]);
assert.equal(r.copies.length, 0, "non-numeric refuses without copying");
assert.match(r.notes[0][1], /Usage: \/copycode \[n\]/, "non-numeric is refused with usage");

r = await run("", [assistantWith("```bash\nls -la | wc -l\n```")]);
assert.equal(r.copies[0], "ls -la | wc -l", "pasted block is the raw source line, no wrap breaks");

clipboard.failNext = true;
r = await run("", [assistantWith("```\nx\n```")]);
assert.equal(r.notes[0][0], "error", "a clipboard failure surfaces as an error notify");
assert.match(r.notes[0][1], /Clipboard write failed: stub clipboard failure/);

entries = [assistantWith("```bash\necho one\n```"), assistantWith("```bash\necho two\n```")];
notes = [];
clipboard.copies = [];
await shortcutOpts.handler(ctx);
assert.equal(clipboard.copies[0], "echo two", "alt+c copies the newest block verbatim");
assert.equal(notes[0][0], "info", "alt+c reports success as info");

const blocksNewestFirst = (branch) => {
	assert(Array.isArray(branch), `blocksNewestFirst walked ${JSON.stringify(branch)} from the newest turn backwards, and it indexes that list — anything else throws inside the selection matcher rather than reporting that the session holds no blocks`);
	const out = [];
	for (let i = branch.length - 1; i >= 0; i--) {
		const text = (branch[i].message?.content ?? [])
			.filter((b) => b?.type === "text")
			.map((b) => b.text ?? "")
			.join("\n");
		out.push(...extractFencedBlocks(text).reverse());
	}
	assert(out.every((b) => typeof b === "string"), `blocksNewestFirst collected ${JSON.stringify(out.length)} block(s) out of ${JSON.stringify(branch.length)} turn(s), and the matcher compares the selection against each of them — a non-string entry never matches and the case reports no rewrite for a block the session holds`);
	return out;
};
const snap = (selection, branch) => {
	assert(typeof selection === "string", `the matcher was handed ${JSON.stringify(selection)} as what the human selected, and it compares that text against the session's blocks — a non-string matches nothing and the case passes on a rewrite that was never attempted`);
	assert(Array.isArray(blocksNewestFirst(branch)), `the matcher was handed ${JSON.stringify(branch)} as the session to match against, and blocksNewestFirst reads that list — anything else throws inside the matcher rather than answering that no block matches`);
	return snapSelectionToSource(selection, blocksNewestFirst(branch));
};
for (const [, handler] of registered.on) await handler({}, ctx);

const block = "printf '%s\\n' alpha";
assert.equal(snap("```bash\nprintf '%s\\n' alpha\n```", [assistantWith(`\`\`\`bash\n${block}\n\`\`\``)]), block, "fence rows and the indent are dropped, the source comes back");
assert.equal(snap("  printf '%s\\n' alpha  ", [assistantWith(`\`\`\`bash\n${block}\n\`\`\``)]), block, "a row's leading indent and trailing padding are not part of the source");
assert.equal(snap("printf '%s\\n' alpha", []), undefined, "no fenced block in the session means no rewrite");
assert.equal(snap("```", [assistantWith(`\`\`\`bash\n${block}\n\`\`\``)]), undefined, "a fence-only selection is left alone");
assert.equal(snap("unrelated prose", [assistantWith(`\`\`\`bash\n${block}\n\`\`\``)]), undefined, "a selection that matches no block is left alone");

const long = "printf '%s\\n' a b c d e f g h i j k l m n o p q r s t u v w x y z";
const branch = [assistantWith(`\`\`\`bash\n${long}\n\`\`\``)];
assert.equal(
	snap("printf '%s\\n' a b c d e \nf g h i j k l m n o p q \nr s t u v w x y z", branch),
	long,
	"a word-wrapped long line (the separator space dropped at each break) is reassembled into its single source line — the #258 acceptance case",
);
assert.equal(
	snap("printf '%s\\n' a b c d e\nf g h i j k l m n o p q\nr s t u v w x y z", branch),
	long,
	"a char-wrapped long line (no separator dropped) is reassembled the same way",
);

const twoLines = [assistantWith("```bash\necho one\necho two\n```")];
assert.equal(snap("echo two", twoLines), "echo two", "a partial selection returns that source span, not the whole block");
assert.equal(snap("echo one\necho two", twoLines), "echo one\necho two", "a two-line selection returns both source lines");
assert.equal(snap("echo one  \n  echo two", twoLines), "echo one\necho two", "indent inside the selection is not carried into the copy");

const ambiguous = [assistantWith("```bash\nfoo bar\n```"), assistantWith("```bash\nfoobar\n```")];
assert.equal(snap("foobar", ambiguous), undefined, "a squashed selection two blocks answer differently is left alone — wrong source is worse than the rendered rows");
assert.equal(snap("foo bar", [assistantWith("```bash\nfoo bar\n```"), assistantWith("```bash\nzzz\n```")]), "foo bar", "a selection only one block answers is still rewritten");
const repeated = [assistantWith("```bash\necho a\n```"), assistantWith("```bash\necho a\n```")];
assert.equal(snap("echo a", repeated), "echo a", "two blocks with identical source agree, so the copy proceeds");

assert.equal(typeof globalThis[SNAPSHOT_GLOBAL], "function", "the session_start hook installed the global the renderer calls");
assert.equal(globalThis[SNAPSHOT_GLOBAL]("```\n```"), undefined, "the installed global delegates to the matcher");

console.log("COPYCODE-CHILD-OK");
