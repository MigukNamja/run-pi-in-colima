// copy-code.ts — /copycode [n]: copy a fenced code block VERBATIM from the
// raw assistant transcript (#264). Works around #258 (rendered blocks paste
// fences, indent, and soft-wrap row breaks): the transcript text was never
// rendered, wrapped, or indented. Deliberate-copy path only — drag-select
// stays upstream (earendil-works/pi#11660). Transport: pi's public
// copyToClipboard (OSC 52 in the sandbox container; delivery is the
// terminal's to accept, which is why the success notify says "sent", never
// "copied").
//
// Loaded user-scope: tui.mts's piSyncHooks copies this whole directory to
// /home/agent/.pi/agent/extensions at every container start.
//
// The static value import pins the name at module scope, but pi loads
// extensions through jiti, whose CJS interop degrades a MISSING named export
// to `undefined` instead of throwing (verified against pi 1.4.0). The factory
// guard below converts that silent degradation into the loud failure the
// command must have: a moved/renamed export makes the load throw, pi reports
// "Failed to load extension" at startup and refuses non-interactive runs —
// never a silently-dead command.
import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

// CommonMark fenced-code extraction, minimal: an opening fence is 3+ backticks
// or tildes indented 0–3 spaces (4+ is an indented code block, not a fence);
// a closing fence is the same character, at least as long; the opener's info
// string is discarded; an unclosed fence still yields its lines (best effort).
// A lone trailing \r is stripped from every line so CRLF transcript text
// copies as a paste-safe block. Exported for test/copycode.test.mjs — pi
// consumes only the default factory below.
export function extractFencedBlocks(text: string): string[] {
	const blocks: string[] = [];
	let open: { char: string; len: number } | null = null;
	let buf: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (!open && m) {
			open = { char: m[1][0], len: m[1].length };
		} else if (open && m && m[1][0] === open.char && m[1].length >= open.len) {
			blocks.push(buf.join("\n"));
			open = null;
			buf = [];
		} else if (open) {
			buf.push(line);
		}
	}
	if (open) blocks.push(buf.join("\n")); // unclosed fence: keep what we have
	return blocks.filter((b) => b.trim().length > 0);
}

export default function (pi: ExtensionAPI) {
	if (typeof copyToClipboard !== "function") {
		throw new Error(
			"@earendil-works/pi-coding-agent did not export copyToClipboard — pi moved or renamed it; /copycode would be dead on arrival",
		);
	}
	pi.registerCommand("copycode", {
		description: "Copy a code block verbatim (source text — no fences, indent, or wrap)",
		handler: async (args, ctx) => {
			const want = parseInt(args.trim(), 10);
			const n = Number.isFinite(want) && want >= 1 ? want : 1;
			if (args.trim() !== "" && String(n) !== args.trim()) {
				ctx.ui.notify("Usage: /copycode [n] — n = 1 copies the newest block", "warning");
				return;
			}
			const blocks: string[] = [];
			const entries = ctx.sessionManager.getBranch(); // oldest → newest
			for (let i = entries.length - 1; i >= 0; i--) {
				const e = entries[i] as { type?: string; message?: { role?: string; content?: unknown } };
				if (e.type !== "message" || e.message?.role !== "assistant") continue;
				const c = e.message.content;
				// Assistant TEXT parts only: tool-call arguments and results also
				// carry fences the user may never have seen rendered — exclude them.
				const text = Array.isArray(c)
					? c
							.filter((b) => (b as { type?: string })?.type === "text")
							.map((b) => String((b as { text?: string })?.text ?? ""))
							.join("\n")
					: typeof c === "string"
						? c
						: "";
				blocks.push(...extractFencedBlocks(text).reverse()); // recency order
			}
			const block = blocks[n - 1];
			if (!block) {
				ctx.ui.notify(
					blocks.length
						? `Only ${blocks.length} code block(s) in this session — /copycode ${blocks.length} copies the oldest`
						: "No fenced code block in this session yet",
					"warning",
				);
				return;
			}
			try {
				await copyToClipboard(block);
				ctx.ui.notify(
					`Sent ${block.split("\n").length} line(s) to the terminal clipboard (verbatim source${n > 1 ? `, ${n}-newest block` : ""})`,
					"info",
				);
			} catch (err) {
				ctx.ui.notify(`Clipboard write failed: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});
}
