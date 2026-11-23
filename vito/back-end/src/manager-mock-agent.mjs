export function dryRunRequested(options = {}, env = process.env) {
  return options.dryRun ?? env.VITO_MANAGER_DRY_RUN === "1";
}

export function createMockAgent({ script = null } = {}) {
  const steps = script ?? ((message) => [{ tool: "spawn", args: { task: message } }]);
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
