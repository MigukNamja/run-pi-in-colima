import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CHECKS, type Check, type Exec } from "./checks.ts";
import { Seen } from "./changed.ts";

const WATCHED = new Set(["edit", "write", "bash"]);
const LEAD = "\n\non-edit checks found problems in what you just changed; fix them now, the gate refuses them later:\n";
const SPILL = join("tmp", "onedit-findings.log");
export const BOUND_MS = 8000;
export const NOTE_MAX = 12000;

export type Options = { checks?: Check[]; boundMs?: number };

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

function spill(cwd: string, found: string): string | undefined {
	try {
		mkdirSync(join(cwd, "tmp"), { recursive: true });
		writeFileSync(join(cwd, SPILL), found);
		return SPILL;
	} catch {
		return undefined;
	}
}

function head(lines: string[], room: number): { text: string; withheld: number } {
	const kept: string[] = [];
	let used = 0;
	while (kept.length < lines.length && used + lines[kept.length].length + 1 <= room) {
		kept.push(lines[kept.length]);
		used += lines[kept.length].length + 1;
	}
	return { text: kept.join("\n"), withheld: lines.length - kept.length };
}

export function note(found: string, cwd: string): string {
	if (LEAD.length + found.length <= NOTE_MAX) return `${LEAD}${found}`;
	const lines = found.split("\n");
	const at = spill(cwd, found);
	const where = at ? `the complete list is in ${at}, read in slices with head or grep, never whole` : "bash .github/scripts/verify-local.sh still prints the complete list before the push";
	const tail = (n: number) => `\n\n${n} more finding ${n === 1 ? "line" : "lines"} are withheld, so this note is a partial verdict and not the complete list; ${where}.`;
	const kept = head(lines, NOTE_MAX - LEAD.length - tail(lines.length).length);
	return `${LEAD}${kept.text}${tail(kept.withheld)}`;
}

export default function (pi: ExtensionAPI, options: Options = {}) {
	const changed = changedFiles(pi, new Seen());
	const find = findings(pi, options.checks ?? CHECKS, options.boundMs ?? BOUND_MS);

	pi.on("session_start", async (_e, ctx) => {
		await changed(ctx.cwd).catch((error) => console.error(`onedit: seed failed: ${error}`));
	});

	pi.on("tool_result", async (event, ctx) => {
		if (!WATCHED.has(event.toolName) || ctx.signal?.aborted) return undefined;
		try {
			const files = await changed(ctx.cwd, ctx.signal);
			const found = files.length ? await find(ctx.cwd, files, ctx.signal) : "";
			if (!found) return undefined;
			return { content: [...event.content, { type: "text", text: note(found, ctx.cwd) }] };
		} catch (error) {
			console.error(`onedit: ${error}`);
			return undefined;
		}
	});
}
