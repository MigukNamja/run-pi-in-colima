export function watchdogSnapshot({ agentFound = true, active = false } = {}) {
  return {
    ok: true,
    agentFound,
    agentPids: agentFound ? [123] : [],
    active,
    processes: agentFound
      ? [
          { pid: 123, ppid: 1, role: "agent", state: "S", cmd: "pi -p --mode json --model x", cpuMsDelta: active ? 30 : 0, writeBytesDelta: 0, fdFiles: [] },
          { pid: 124, ppid: 123, role: "descendant", state: "S", cmd: "bash -c npm run verify", cpuMsDelta: 0, writeBytesDelta: active ? 4096 : 0, fdFiles: [] },
        ]
      : [{ pid: 1, ppid: 0, role: "container", state: "S", cmd: "node entrypoint", cpuMsDelta: 0, writeBytesDelta: 0, fdFiles: [] }],
    fdFiles: [],
    newestFiles: [],
    errors: [],
  };
}

export function fakeProvider() {
  let finish;
  let closed = false;
  const handle = {
    worktreePath: "/w",
    exec(command, options = {}) {
      if (command === "agent") {
        options.onLine?.("one line");
        return new Promise((done) => {
          finish = done;
        });
      }
      return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
    },
    close() {
      closed = true;
      return Promise.resolve();
    },
  };
  return {
    provider: { tag: "fake", create: () => handle },
    finish: () => finish?.({ exitCode: 0 }),
    closed: () => closed,
  };
}
