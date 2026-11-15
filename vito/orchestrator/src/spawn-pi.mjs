
function shellSingleQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function piPrintCommand(model) {
  return `pi -p --mode json --model ${shellSingleQuote(model)}`;
}

export function extractSessionId(line) {
  if (typeof line !== "string" || !line.startsWith("{")) return null;
  try {
    const obj = JSON.parse(line);
    if (obj.type === "session" && typeof obj.id === "string") return obj.id;
  } catch {}
  return null;
}

export function agentLineSink(events, state) {
  return (line) => {
    events.append(line);
    const id = extractSessionId(line);
    if (id) state.sessionId = id;
  };
}
