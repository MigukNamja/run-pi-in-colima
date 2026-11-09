import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const SNAPSHOT_GLOBAL = "__sandcastleClipboardSnapshot";

type OpenFence = { char: string; len: number };

function closesOpenFence(m: RegExpExecArray | null, open: OpenFence | null): boolean {
	return open !== null && m !== null && m[1][0] === open.char && m[1].length >= open.len;
}

export function extractFencedBlocks(text: string): string[] {
	const blocks: string[] = [];
	let open: OpenFence | null = null;
	let buf: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (!open && m) {
			open = { char: m[1][0], len: m[1].length };
		} else if (closesOpenFence(m, open)) {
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

function isFenceRow(line: string): boolean {
	return /^ {0,3}(`{3,}|~{3,})/.test(line);
}

function squash(text: string): { flat: string; at: number[] } {
	const at: number[] = [];
	let flat = "";
	for (let i = 0; i < text.length; i++) {
		if (/\s/.test(text[i])) continue;
		flat += text[i];
		at.push(i);
	}
	return { flat, at };
}

function trimFenceRows(rows: string[]): string[] {
	while (rows.length && isFenceRow(rows[0])) rows.shift();
	while (rows.length && isFenceRow(rows[rows.length - 1])) rows.pop();
	return rows;
}

function matchBlockAgainstSelection(block: string, want: string, found: Set<string>): void {
	const { flat, at } = squash(block);
	const start = flat.indexOf(want);
	if (start === -1) return;
	found.add(block.slice(at[start], at[start + want.length - 1] + 1));
}

export function snapSelectionToSource(selection: string, blocks: string[]): string | undefined {
	const { flat: want } = squash(trimFenceRows(selection.split("\n")).join("\n"));
	if (!want) return undefined;
	const found = new Set<string>();
	for (const block of blocks) {
		matchBlockAgainstSelection(block, want, found);
	}
	return found.size === 1 ? [...found][0] : undefined;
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

type Ctx = {
	sessionManager: { getBranch: () => Array<{ type?: string; message?: { role?: string; content?: unknown } }> };
	ui: { notify: (message: string, level: string) => void };
};

async function copyBlock(ctx: Ctx, n: number): Promise<void> {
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
			await copyBlock(ctx as Ctx, n);
		},
	});
	pi.registerShortcut("alt+c", {
		description: "Copy the newest code block verbatim (no fences, indent, or wrap)",
		handler: async (ctx) => {
			await copyBlock(ctx as Ctx, 1);
		},
	});
	const install = (ctx: Ctx) => {
		(globalThis as Record<string, unknown>)[SNAPSHOT_GLOBAL] = (text: string) =>
			snapSelectionToSource(text, collectBlocksNewestFirst(ctx.sessionManager.getBranch()));
	};
	pi.on("session_start", (_event, ctx) => install(ctx as Ctx));
	pi.on("input", (_event, ctx) => install(ctx as Ctx));
}
