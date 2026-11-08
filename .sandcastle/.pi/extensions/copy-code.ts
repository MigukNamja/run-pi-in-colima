import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
	if (open) blocks.push(buf.join("\n"));
	return blocks.filter((b) => b.trim().length > 0);
}

function copycodeMessageText(e: { type?: string; message?: { role?: string; content?: unknown } }): string {
	if (e.type !== "message" || e.message?.role !== "assistant") return "";
	const c = e.message.content;
	if (Array.isArray(c)) {
		return c
			.filter((b) => (b as { type?: string })?.type === "text")
			.map((b) => String((b as { text?: string })?.text ?? ""))
			.join("\n");
	}
	return typeof c === "string" ? c : "";
}

function collectBlocksNewestFirst(entries: Array<{ type?: string; message?: { role?: string; content?: unknown } }>): string[] {
	const blocks: string[] = [];
	for (let i = entries.length - 1; i >= 0; i--) {
		blocks.push(...extractFencedBlocks(copycodeMessageText(entries[i])).reverse());
	}
	return blocks;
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
			const blocks = collectBlocksNewestFirst(ctx.sessionManager.getBranch());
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
