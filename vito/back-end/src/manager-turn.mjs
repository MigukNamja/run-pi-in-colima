import { buildTurnPrompt } from "./turnprompt.mjs";
import { createToolCaller } from "./manager-tools.mjs";

const MAX_TIMER_MS = 2 ** 31 - 1;
export const STUCK_TURN_MS = 30 * 60 * 1000;

export class ManagerTurn {
  constructor({ agent, callTool, notify, timeoutMs = STUCK_TURN_MS, tickets = () => [], attach = null, now = Date.now, schedule = setTimeout }) {
    this.agent = agent;
    this.callTool = callTool;
    this.notify = notify;
    this.timeoutMs = timeoutMs;
    this.tickets = tickets;
    this.attach = attach;
    this.now = now;
    this.schedule = schedule;
    this.tail = Promise.resolve();
    this.active = null;
  }

  get busy() {
    return this.active !== null;
  }

  submit(message) {
    const turn = this.tail.then(() => this.#run(message));
    this.tail = turn.catch(() => {});
    return turn;
  }

  async #run(message) {
    const journal = [];
    const first = await this.#attempt(message, journal);
    if (first.status !== "failed") return first;
    if (first.usageLimit && Number.isFinite(first.resetAt)) return this.#park(message, journal, first);
    return this.#finish(await this.#attempt(message, journal));
  }

  async #finish(result) {
    if (result.status === "failed") await this.notify(`The manager turn failed: ${result.error}`);
    return result;
  }

  async #park(message, journal, failed) {
    const waitMs = Math.min(MAX_TIMER_MS, Math.max(0, failed.resetAt - this.now()));
    const minutes = Math.ceil(waitMs / 60000);
    await this.notify(`Needs you: the manager hit a usage limit; the turn is parked and resumes once in about ${minutes} minute${minutes === 1 ? "" : "s"}.`);
    const resumed = new Promise((resolve) => {
      this.schedule(() => {
        const turn = this.tail.then(() => this.#attempt(message, journal)).then((r) => this.#finish(r));
        this.tail = turn.catch(() => {});
        resolve(turn);
      }, waitMs);
    });
    return { status: "parked", resumeAt: failed.resetAt, resumed };
  }

  #journaled(journal) {
    const used = new Set();
    return async (tool, args) => {
      const key = JSON.stringify([tool, args ?? null]);
      const index = journal.findIndex((entry, i) => entry.key === key && !used.has(i));
      if (index >= 0) {
        used.add(index);
        return journal[index].result;
      }
      const result = await this.callTool(tool, args);
      journal.push({ key, result });
      used.add(journal.length - 1);
      return result;
    };
  }

  async #attempt(message, journal) {
    const controller = new AbortController();
    let timer;
    const stuck = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("killed");
      }, this.timeoutMs);
    });
    const callTool = this.callTool ? this.#journaled(journal) : this.callTool;
    const work = Promise.resolve()
      .then(() => this.agent.run({ message, prompt: buildTurnPrompt({ message, tickets: this.tickets(), attach: this.attach }), signal: controller.signal, callTool }))
      .then(() => "done", (error) => ({ error }));
    this.active = work;
    try {
      const outcome = await Promise.race([work, stuck]);
      if (outcome === "killed") {
        await this.notify(`The manager turn was stuck for ${Math.round(this.timeoutMs / 60000)} minutes and was killed.`);
        return { status: "killed" };
      }
      if (outcome === "done") return { status: "done" };
      const { error } = outcome;
      return { status: "failed", error: error.message, usageLimit: error.usageLimit === true, resetAt: error.resetAt };
    } finally {
      clearTimeout(timer);
      this.active = null;
    }
  }
}

function createReplyAgent() {
  return {
    async run({ message, signal, callTool }) {
      if (signal.aborted) return;
      await callTool("say", { text: `Received: ${message.trim()}` });
    },
  };
}

export function createManagerTurns({ baseUrl, managerToken, agent = createReplyAgent() }) {
  const turns = new Map();
  const turnFor = (managerId) => {
    if (!turns.has(managerId)) {
      const callTool = createToolCaller({ baseUrl: baseUrl(), managerId, managerToken });
      turns.set(managerId, new ManagerTurn({ agent, callTool, notify: (text) => callTool("say", { text }) }));
    }
    return turns.get(managerId);
  };
  return { submit: (text, managerId) => turnFor(managerId).submit(text) };
}
