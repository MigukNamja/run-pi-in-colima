import { applyDefaults } from "./clarify.mjs";

export function dryRunRequested(options = {}, env = process.env) {
  return options.dryRun ?? env.VITO_MANAGER_DRY_RUN === "1";
}

const VAGUE_WORDS = 5;

export function isVague(message) {
  return message.trim().split(/\s+/).length < VAGUE_WORDS;
}

export function mockQuestions(message) {
  return [
    { question: `Which part of the project should "${message.trim()}" touch?`, default: "whatever the task most plainly refers to" },
    { question: "How will you know it is done?", default: "the existing tests pass and new behaviour is tested" },
  ];
}

function defaultScript() {
  let pending = null;
  return (message) => {
    if (pending) {
      const { task, questions } = pending;
      pending = null;
      return [{ tool: "spawn", args: { task: applyDefaults(task, questions, message) } }];
    }
    if (!isVague(message)) return [{ tool: "spawn", args: { task: message } }];
    pending = { task: message, questions: mockQuestions(message) };
    return [{ tool: "clarify", args: { questions: pending.questions } }];
  };
}

export function createMockAgent({ script = null } = {}) {
  const steps = script ?? defaultScript();
  return {
    async run({ message, signal, callTool }) {
      const list = typeof steps === "function" ? steps(message) : steps;
      for (const step of list) {
        if (signal.aborted) return;
        if (step.hang) {
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
          return;
        }
        await callTool(step.tool, step.args);
      }
    },
  };
}
