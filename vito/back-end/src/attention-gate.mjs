import { listRunRows } from "./runs.mjs";
import { questionsView } from "./cockpit-manager-view.mjs";

export const POLL_MS = 60 * 1000;
export const MIN_TURN_GAP_MS = 5 * 60 * 1000;
export const IDLE_MS = 2 * 60 * 60 * 1000;
const ATTENTION_STATUSES = ["blocked", "failed", "review", "waiting"];

function idleItem(row, now) {
  const since = Date.parse(row.updatedAt ?? row.startedAt ?? row.createdAt);
  if (row.status !== "running" || !Number.isFinite(since) || now - since < IDLE_MS) return [];
  return [{ key: `idle:${row.id}:${row.startedAt ?? row.createdAt}`, text: `run ${row.id} has been idle for 2 hours: ${row.title}` }];
}

function statusItem(row, last, primed) {
  if (!primed || !ATTENTION_STATUSES.includes(row.status) || last === row.status) return [];
  return [{ key: `status:${row.id}:${row.status}`, text: `run ${row.id} entered ${row.status}: ${row.title}` }];
}

export function runItems(rows, state, now) {
  const items = [];
  for (const row of rows) {
    const last = state.statuses.get(row.id);
    state.statuses.set(row.id, row.status);
    items.push(...statusItem(row, last, state.primed), ...idleItem(row, now));
  }
  return items;
}

export function questionItems(runsDir) {
  return questionsView(runsDir).open.map((q) => ({ key: `question:${q.key}`, text: `new question from ${q.source.name}` }));
}

export function issueItems(issues, state) {
  const items = [];
  for (const issue of issues.filter((i) => (i.state ?? "open") === "open")) {
    const labels = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)).sort().join(",");
    const signature = `${issue.number}:${labels}`;
    if (state.issues.get(issue.number) === signature) continue;
    const known = state.issues.has(issue.number);
    state.issues.set(issue.number, signature);
    if (state.primedIssues) items.push({ key: `issue:${signature}`, text: `${known ? "relabelled" : "new"} open issue #${issue.number}: ${issue.title} [${labels}]` });
  }
  state.primedIssues = true;
  return items;
}

export class AttentionGate {
  constructor({ runsDir, submit, fetchIssues = null, now = Date.now, schedule = setTimeout, cancel = clearTimeout }) {
    Object.assign(this, { runsDir, submit, fetchIssues, now, schedule, cancel });
    this.state = { statuses: new Map(), issues: new Map(), primed: false, primedIssues: false };
    this.reported = new Set();
    this.pending = [];
    this.etag = null;
    this.lastTurnAt = -Infinity;
    this.timer = null;
    this.stopped = true;
  }

  #note(items) {
    for (const item of items) {
      if (this.reported.has(item.key)) continue;
      if (!item.key.startsWith("status:")) this.reported.add(item.key);
      this.pending.push(item);
    }
  }

  async #poll() {
    this.#note(runItems(listRunRows(this.runsDir), this.state, this.now()));
    this.state.primed = true;
    this.#note(questionItems(this.runsDir));
    if (!this.fetchIssues) return;
    try {
      const res = await this.fetchIssues({ etag: this.etag });
      if (res.status === 304) return;
      if (res.etag) this.etag = res.etag;
      this.#note(issueItems(res.issues ?? [], this.state));
    } catch {}
  }

  async tick() {
    await this.#poll();
    if (this.pending.length === 0 || this.now() - this.lastTurnAt < MIN_TURN_GAP_MS) return false;
    const batch = this.pending.splice(0);
    const lines = batch.map((item) => `- ${item.text}`).join("\n");
    try {
      await this.submit(`Attention: ${batch.length} new item${batch.length === 1 ? "" : "s"} since the last turn.\n${lines}`);
    } catch (error) {
      this.pending.unshift(...batch);
      throw error;
    }
    this.lastTurnAt = this.now();
    return true;
  }

  start() {
    this.stopped = false;
    const loop = async () => {
      try {
        await this.tick();
      } catch {}
      if (!this.stopped) this.timer = this.schedule(loop, POLL_MS);
    };
    this.timer = this.schedule(loop, 0);
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) this.cancel(this.timer);
  }
}

export function createIssueFetcher({ request, repo, token }) {
  return async ({ etag }) => {
    const headers = { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(etag ? { "if-none-match": etag } : {}) };
    const res = await request({ path: `/repos/${repo}/issues?state=open&per_page=100`, headers });
    if (res.status === 304) return { status: 304 };
    if (res.status !== 200) throw new Error(`issues fetch answered ${res.status}`);
    return { status: 200, etag: res.headers?.etag ?? null, issues: JSON.parse(res.body).filter((i) => !i.pull_request) };
  };
}
