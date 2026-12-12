import assert from "node:assert/strict";

export const killGroup = (child, signal = "SIGKILL") => {
  if (!child?.pid) return;
  assert(Number.isInteger(child.pid) && child.pid > 0, `killGroup signals -${child.pid} to reach the shard's process group; spawn hands it a pid that is a positive whole number once the shard is up, and a negative or fractional pid would negate onto an arbitrary process — or throw where the catch below masks a shard left alive`);
  assert(typeof signal === "string" && signal !== "", `killGroup hands ${JSON.stringify(signal)} to process.kill as the signal name; killGroups forwards whatever its caller gave, and a name that is not a non-empty string throws inside the kill, the fallback throws too, and the shard's group survives the reap`);
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      return;
    }
  }
};

export const killGroups = (children, signal) => {
  assert(Array.isArray(children), `killGroups received ${typeof children} and forEach-es it as the shard handles; test-parallel hands it shards.map((s) => s.child), which is always an array, and a non-array would throw before a single shard is signalled`);
  assert(signal === undefined || typeof signal === "string", `killGroups forwards ${JSON.stringify(signal)} to killGroup as the signal name; the "SIGKILL" default applies only to undefined, and any other non-string would be handed to process.kill unchecked`);
  children.forEach((c) => killGroup(c, signal));
};

export const reapOnSignals = (children) => {
  assert(Array.isArray(children), `reapOnSignals reaps ${typeof children} as the shard handles on exit and on signal; test-parallel hands it shards.map((s) => s.child), and a non-array would register handlers that throw instead of reaping`);
  process.on("exit", () => killGroups(children));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const code = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[sig];
    assert(Number.isInteger(code), `signal ${sig} has no exit code in the reap map; 128 + undefined is NaN, and process.exit(NaN) throws a RangeError instead of reporting the signal death`);
    process.on(sig, () => {
      killGroups(children);
      process.exit(128 + code);
    });
  }
};