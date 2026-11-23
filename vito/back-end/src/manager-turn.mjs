import { buildTurnPrompt } from "./turnprompt.mjs";

export const STUCK_TURN_MS = 30 * 60 * 1000;

export class ManagerTurn {
  constructor({ agent, callTool, notify, timeoutMs = STUCK_TURN_MS, tickets = () => [], attach = null }) {
    this.agent = agent;
    this.callTool = callTool;
    this.notify = notify;
    this.timeoutMs = timeoutMs;
    this.tickets = tickets;
    this.attach = attach;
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
    const controller = new AbortController();
    let timer;
    const stuck = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("killed");
      }, this.timeoutMs);
    });
    const work = Promise.resolve()
      .then(() => this.agent.run({ message, prompt: buildTurnPrompt({ message, tickets: this.tickets(), attach: this.attach }), signal: controller.signal, callTool: this.callTool }))
      .then(() => "done", (error) => ({ error }));
    this.active = work;
    try {
      const outcome = await Promise.race([work, stuck]);
      if (outcome === "killed") {
        await this.notify(`The manager turn was stuck for ${Math.round(this.timeoutMs / 60000)} minutes and was killed.`);
        return { status: "killed" };
      }
      if (outcome === "done") return { status: "done" };
      await this.notify(`The manager turn failed: ${outcome.error.message}`);
      return { status: "failed", error: outcome.error.message };
    } finally {
      clearTimeout(timer);
      this.active = null;
    }
  }
}
