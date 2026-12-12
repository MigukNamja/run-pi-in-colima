import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const SETTLE_BOUND_MS = 90000;
export const MAX_CONTINUATIONS = 2;
export const SETTLE_STEPS = ["depgraph", "health", "complexity", "reachability"];

const TOOLS = resolve(dirname(new URL(import.meta.url).pathname), "..", "..", "..");

export type SettleOptions = { steps?: string[]; script?: string; boundMs?: number; enabled?: boolean };

type Run = (cmd: string, args: string[], o?: { cwd?: string; signal?: AbortSignal; timeout?: number }) => Promise<{ stdout?: string; stderr?: string; code?: number }>;

export function settleEnabled(cwd: string): boolean {
	const flag = process.env.ONEDIT_SETTLE;
	if (flag === "0") return false;
	if (flag === "1") return true;
	if (process.env.CEZ_TASK_ID) return false;
	return existsSync(join(cwd, "tmp", "ticket.md"));
}

async function out(run: Run, cwd: string, signal: AbortSignal, cmd: string, args: string[]): Promise<string | undefined> {
	const r = await run(cmd, args, { cwd, signal });
	return r.code === 0 ? (r.stdout ?? "").trim() : undefined;
}

async function forkPoint(run: Run, cwd: string, signal: AbortSignal): Promise<string | undefined> {
	const pinned = join(cwd, "tmp", "fork.sha");
	if (existsSync(pinned)) return readFileSync(pinned, "utf8").trim();
	return (await out(run, cwd, signal, "git", ["merge-base", "origin/main", "HEAD"])) ?? "HEAD";
}

type Snapshot = { tree: string; commit: string; index: string };

async function snapshot(run: Run, cwd: string, signal: AbortSignal, dir: string): Promise<Snapshot | undefined> {
	const index = await out(run, cwd, signal, "git", ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
	if (!index) return undefined;
	const copy = join(dir, "index");
	if (existsSync(index)) copyFileSync(index, copy);
	const env = `GIT_INDEX_FILE=${copy}`;
	if ((await run("env", [env, "git", "add", "-A"], { cwd, signal })).code !== 0) return undefined;
	const tree = await out(run, cwd, signal, "env", [env, "git", "write-tree"]);
	const head = await out(run, cwd, signal, "git", ["rev-parse", "HEAD"]);
	if (!tree || !head) return undefined;
	const commit = await out(run, cwd, signal, "git", ["-c", "user.name=onedit", "-c", "user.email=onedit@localhost", "commit-tree", tree, "-p", head, "-m", "onedit settle snapshot"]);
	return commit ? { tree, commit, index: copy } : undefined;
}

async function headTree(run: Run, cwd: string, signal: AbortSignal): Promise<string | undefined> {
	return out(run, cwd, signal, "git", ["rev-parse", "HEAD^{tree}"]);
}

async function judge(run: Run, o: { cwd: string; base: string; head: string; index: string; script: string; steps: string[]; signal: AbortSignal }): Promise<string> {
	const parts = await Promise.all(o.steps.map(async (step) => {
		try {
			const r = await run("env", [`GIT_INDEX_FILE=${o.index}`, `VERIFY_BASE=${o.base}`, `VERIFY_HEAD=${o.head}`, "bash", o.script, "--only", step], { cwd: o.cwd, signal: o.signal });
			if (r.code !== 1 || o.signal.aborted) return "";
			const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim().split("\n").filter((l) => l.trim() && !/^(==|\s*(took |local only|\d+ passed|failed: ))/.test(l)).slice(-40).join("\n");
			return `[${step}]\n${text}`;
		} catch {
			return "";
		}
	}));
	return parts.filter(Boolean).join("\n");
}

type Ctx = { cwd: string; signal?: AbortSignal };

function bounded(ctx: Ctx, ms: number) {
	const bound = new AbortController();
	const stop = () => bound.abort();
	ctx.signal?.addEventListener("abort", stop);
	const timer = setTimeout(stop, ms);
	const release = () => {
		clearTimeout(timer);
		ctx.signal?.removeEventListener("abort", stop);
		bound.abort();
	};
	return { signal: bound.signal, release };
}

type State = { judged?: string; continuations: number; steps: string[]; script: string };

async function judgeAndRemember(st: State, run: Run, cwd: string, signal: AbortSignal, dir: string): Promise<string> {
	const snap = await snapshot(run, cwd, signal, dir);
	if (!snap || snap.tree === st.judged || snap.tree === (await headTree(run, cwd, signal))) return "";
	st.judged = snap.tree;
	const base = await forkPoint(run, cwd, signal);
	if (!base) return "";
	const found = await judge(run, { cwd, base, head: snap.commit, index: snap.index, script: st.script, steps: st.steps, signal });
	return signal.aborted ? "" : found;
}

function verdict(st: State, entries: unknown[], found: string) {
	const more = st.continuations < MAX_CONTINUATIONS;
	if (more) st.continuations++;
	const lead = more ? "the gates would refuse your uncommitted work as it stands; fix these before you finish:" : "the gates would still refuse your uncommitted work (no more turn-end continuations):";
	const entry = { type: "custom_message" as const, customType: "onedit-settle", content: `${lead}\n${found}`, display: true };
	return more ? { entries: [...entries, entry], continue: true } : { entries: [...entries, entry] };
}

async function settleOnce(pi: ExtensionAPI, st: State, options: SettleOptions, event: { entries: unknown[] }, ctx: Ctx) {
	const { signal, release } = bounded(ctx, options.boundMs ?? SETTLE_BOUND_MS);
	const dir = mkdtempSync(join(tmpdir(), "onedit-settle-"));
	try {
		const run: Run = (c, a, o = {}) => pi.exec(c, a, { ...o, signal });
		const found = await judgeAndRemember(st, run, ctx.cwd, signal, dir);
		return found ? verdict(st, event.entries, found) : undefined;
	} catch (error) {
		console.error(`onedit: settle skipped this turn-end (${error}), so nothing was judged against the uncommitted work; bash .github/scripts/verify-local.sh still runs the steps before the push`);
		return undefined;
	} finally {
		rmSync(dir, { recursive: true, force: true });
		release();
	}
}

export default function (pi: ExtensionAPI, options: SettleOptions = {}) {
	const st: State = { continuations: 0, steps: options.steps ?? SETTLE_STEPS, script: options.script ?? join(TOOLS, ".github", "scripts", "verify-local.sh") };
	pi.on("agent_before_settle", async (event, ctx) => {
		if (!(options.enabled ?? settleEnabled(ctx.cwd)) || ctx.signal?.aborted) return undefined;
		return settleOnce(pi, st, options, event, ctx);
	});
}
