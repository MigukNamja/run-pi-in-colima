// Child harness for test/copycode.test.mjs (the #191 pattern: the REAL
// committed extension bytes, executed under tsx). The parent points NODE_PATH
// at test/fixtures/copycode-stub-node-modules, so the extension's runtime
// import of pi's specifier resolves to the stub — the CJS-shaped resolution
// this repo's `type: "commonjs"` produces, mirrored by NODE_PATH instead of
// pi's jiti aliases.
import assert from "node:assert/strict";

const EXT = new URL("../../.sandcastle/.pi/extensions/copy-code.ts", import.meta.url);
const mod = await import(EXT);

// tsx's ESM-TS interop may wrap the module (the skilltool harness's shape);
// accept either placement for the default factory and the named parser.
const ns = mod.default && typeof mod.default === "object" && "extractFencedBlocks" in mod.default ? mod.default : mod;
const ext = ns.default?.default ?? ns.default;
const { extractFencedBlocks } = ns;

assert.equal(typeof ext, "function", "the module exports a default factory");
assert.equal(typeof extractFencedBlocks, "function", "the module exports the parser for the unit matrix");

// ---------------------------------------------------------------------------
// 1. Parser matrix (A1)
// ---------------------------------------------------------------------------
const parse = (name, text, expected) => assert.deepEqual(extractFencedBlocks(text), expected, `parser: ${name}`);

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
let command = null;
const pi = new Proxy(
	{},
	{
		get(_t, prop) {
			touched.push(String(prop));
			return (name, opts) => {
				command = { name, opts };
			};
		},
	},
);
ext(pi);
assert.deepEqual(
	touched.filter((p) => p !== "registerCommand"),
	[],
	`the factory registers only a command (touched: ${touched.join(", ")})`,
);
assert.equal(command.name, "copycode", "the command registers as /copycode");
assert.match(command.opts.description, /verbatim/, "the description says verbatim");

const msg = (role, text) => ({ type: "message", message: { role, content: [{ type: "text", text }] } });
let entries = [];
let notes = [];

const ctx = {
	sessionManager: { getBranch: () => entries },
	ui: { notify: (m, type) => notes.push([type, m]) },
};

async function run(args, branch) {
	entries = branch;
	notes = [];
	clipboard.copies = [];
	await command.opts.handler(args, ctx); // must never throw (A3)
	return { notes, copies: [...clipboard.copies] };
}

const assistantWith = (text) => msg("assistant", text);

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

console.log("COPYCODE-CHILD-OK");
