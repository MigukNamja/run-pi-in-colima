import { existsSync, readFileSync } from "node:fs";

export function attachRpcChat(child, { onLine } = {}) {
  const state = { settled: false, events: [], buffer: "" };
  const onData = (chunk) => {
    state.buffer += chunk.toString("utf8");
    let nl;
    while ((nl = state.buffer.indexOf("\n")) >= 0) {
      const line = state.buffer.slice(0, nl).replace(/\r$/, "");
      state.buffer = state.buffer.slice(nl + 1);
      onLine?.(line);
      try {
        const record = JSON.parse(line);
        state.events.push(record);
        if (record.type === "agent_settled") state.settled = true;
      } catch {}
    }
  };
  child.stdout?.on("data", onData);
  const send = (command) => {
    if (!child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return false;
    child.stdin.write(`${JSON.stringify(command)}\n`);
    return true;
  };
  return {
    state,
    send,
    steer: (message) => send({ type: "prompt", message: String(message), streamingBehavior: "steer" }),
    close: () => child.stdin?.end(),
  };
}

export function watchSteerLog(file, chat, { intervalMs = 300 } = {}) {
  let consumed = 0;
  const poll = () => {
    if (!existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    const end = text.lastIndexOf("\n") + 1;
    const fresh = text.slice(consumed, end);
    consumed = Math.max(consumed, end);
    for (const line of fresh.split("\n")) {
      if (!line) continue;
      try {
        const { message } = JSON.parse(line);
        if (typeof message === "string" && message) chat.steer(message);
      } catch {}
    }
  };
  const timer = setInterval(poll, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
