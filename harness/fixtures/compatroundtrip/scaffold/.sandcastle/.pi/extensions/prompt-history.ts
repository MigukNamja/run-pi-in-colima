/**
 * Prompt history — remember your last 5 prompts across pi sessions.
 *
 * - Every prompt you submit is saved to ~/.pi/agent/prompt-history.json
 *   (newest first, max 5, no consecutive duplicates).
 * - On session start (TUI mode) the saved prompts are injected into the
 *   editor's prompt history, so the up arrow cycles through your last 5
 *   prompts even in a brand-new session. Down arrow returns to your draft.
 *
 * Install location: ~/.pi/agent/extensions/ (global, auto-discovered)
 * Slash commands (/model, /compact, ...) and extension-injected messages
 * are not stored — only real prompts.
 */

import {
	CustomEditor,
	CONFIG_DIR_NAME,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_PROMPTS = 5;
const HISTORY_DIR = join(homedir(), CONFIG_DIR_NAME, "agent");
const HISTORY_FILE = join(HISTORY_DIR, "prompt-history.json");

/** Load saved prompts (newest first). Returns [] if missing/corrupt. */
function loadHistory(): string[] {
	try {
		const raw = JSON.parse(readFileSync(HISTORY_FILE, "utf8")) as unknown;
		if (!Array.isArray(raw)) return [];
		return raw.filter((x): x is string => typeof x === "string").slice(0, MAX_PROMPTS);
	} catch {
		return [];
	}
}

/** Persist prompts (newest first, capped). Best-effort; never throws. */
function saveHistory(prompts: string[]): void {
	try {
		mkdirSync(HISTORY_DIR, { recursive: true });
		writeFileSync(HISTORY_FILE, JSON.stringify(prompts.slice(0, MAX_PROMPTS), null, 2) + "\n");
	} catch {
		// ignore write failures (read-only FS, etc.)
	}
}

export default function (pi: ExtensionAPI) {
	// Remember each prompt the user submits.
	pi.on("input", (event) => {
		const text = event.text.trim();
		if (!text) return;
		if (event.source === "extension") return; // ignore extension-injected messages
		if (text.startsWith("/")) return; // ignore slash commands
		const history = [text, ...loadHistory().filter((p) => p !== text)].slice(0, MAX_PROMPTS);
		saveHistory(history);
	});

	// Seed the editor's up/down arrow history from the saved prompts.
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || !ctx.hasUI) return;
		const saved = loadHistory();
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = new CustomEditor(tui, theme, keybindings);
			// addToHistory() unshifts, so add oldest first -> newest ends up at index 0,
			// which is what the up arrow shows first.
			for (const prompt of [...saved].reverse()) {
				editor.addToHistory?.(prompt);
			}
			return editor;
		});
	});
}