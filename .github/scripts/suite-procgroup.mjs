export const killGroup = (child, signal = "SIGKILL") => {
  if (!child?.pid) return;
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

export const killGroups = (children, signal) => children.forEach((c) => killGroup(c, signal));

export const reapOnSignals = (children) => {
  process.on("exit", () => killGroups(children));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      killGroups(children);
      process.exit(128 + ({ SIGHUP: 1, SIGINT: 2, SIGTERM: 15 })[sig]);
    });
  }
};
