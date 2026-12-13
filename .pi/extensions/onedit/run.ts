import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CHECKS, type Check, type Exec } from "./checks.ts";
import { Seen } from "./changed.ts";
import { NOTE_CAP, noteText } from "./note.ts";

const WATCHED = new Set(["edit", "write", "bash"]);
export const BOUND_MS = 8000;

export type Options = { checks?: Check[]; boundMs?: number; noteCap?: number };

function within(work: Promise<string[]>, ms: number): Promise<string[] | undefined> {
	let timer: ReturnType<typeof setTimeout>;
	const cut = new Promise<undefined>((done) => {
		timer = setTimeout(() => done(undefined), ms);
	});
	return Promise.race([work, cut]).finally(() => clearTimeout(timer));
}

async function runOne(check: Check, cwd: string, files: string[], exec: Exec, signal: AbortSignal): Promise<string> {
	try {
		const out = (await check.run({ cwd, files, exec, signal }))?.trim();
		return out ? `[${check.name}]\n${out}` : "";
	} catch (error) {
		console.error(`onedit: the ${check.name} check failed (${error}), so this note carries none of its findings; bash .github/scripts/verify-local.sh --only ${check.name} still runs it before the push`);
		return "";
	}
}

function changedFiles(pi: ExtensionAPI, seen: Seen) {
	return async (cwd: string, signal?: AbortSignal): Promise<string[]> => {
		const r = await pi.exec("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd, signal, timeout: 3000 });
		return seen.update(cwd, r.stdout ?? "");
	};
}

function findings(pi: ExtensionAPI, checks: Check[], boundMs: number) {
	return async (cwd: string, files: string[], outer?: AbortSignal): Promise<string> => {
		const bound = new AbortController();
		const stop = () => bound.abort();
		outer?.addEventListener("abort", stop);
		const exec: Exec = (c, a, o = {}) => pi.exec(c, a, { ...o, signal: bound.signal });
		const all = await within(Promise.all(checks.map((check) => runOne(check, cwd, files, exec, bound.signal))), boundMs);
		outer?.removeEventListener("abort", stop);
		bound.abort();
		if (!all) console.error(`onedit: gave up after ${boundMs} ms with the checks unfinished, so this note carries none of their findings; bash .github/scripts/verify-local.sh still runs them before the push`);
		return (all ?? []).filter(Boolean).join("\n");
	};
}

export default function (pi: ExtensionAPI, options: Options = {}) {
	const changed = changedFiles(pi, new Seen());
	const find = findings(pi, options.checks ?? CHECKS, options.boundMs ?? BOUND_MS);
	const noteCap = options.noteCap ?? NOTE_CAP;

	pi.on("session_start", async (_e, ctx) => {
		await changed(ctx.cwd).catch((error) => console.error(`onedit: seed failed: ${error}`));
	});

	pi.on("tool_result", async (event, ctx) => {
		if (!WATCHED.has(event.toolName) || ctx.signal?.aborted) return undefined;
		try {
			const files = await changed(ctx.cwd, ctx.signal);
			const found = files.length ? await find(ctx.cwd, files, ctx.signal) : "";
			if (!found) return undefined;
			return { content: [...event.content, { type: "text", text: noteText(ctx.cwd, found, noteCap) }] };
		} catch (error) {
			console.error(`onedit: ${error}`);
			return undefined;
		}
	});
}
