import readline from "node:readline";

function execArgs(containerName, command, opts) {
  const effectiveCommand = opts.sudo ? `sudo ${command}` : command;
  const args = ["exec"];
  if (opts.stdin !== undefined) args.push("-i");
  if (opts.cwd) args.push("-w", opts.cwd);
  args.push(containerName, "sh", "-c", effectiveCommand);
  return args;
}

function execWithLines(proc, opts, maxOutputTailChars, resolvePromise) {
  const onLine = opts.onLine;
  const stdoutTail = [];
  let stdoutTailChars = 0;
  const stderrChunks = [];
  const pushTail = (line) => {
    stdoutTail.push(line);
    stdoutTailChars += line.length + 1;
    while (stdoutTailChars > maxOutputTailChars && stdoutTail.length > 1) {
      stdoutTailChars -= stdoutTail.shift().length + 1;
    }
  };
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    pushTail(line);
    onLine(line);
  });
  proc.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString()));
  proc.on("close", (code) => {
    resolvePromise({ stdout: stdoutTail.join("\n"), stderr: stderrChunks.join(""), exitCode: code ?? 0 });
  });
}

function execWithChunks(proc, resolvePromise) {
  const stdoutChunks = [];
  const stderrChunks = [];
  proc.stdout.on("data", (chunk) => stdoutChunks.push(chunk.toString()));
  proc.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString()));
  proc.on("close", (code) => {
    resolvePromise({ stdout: stdoutChunks.join(""), stderr: stderrChunks.join(""), exitCode: code ?? 0 });
  });
}

function interactiveExecIn(containerName, spawnImpl) {
  return (args, opts) => {
    return new Promise((resolvePromise, rejectPromise) => {
      const dockerArgs = ["exec"];
      if ("isTTY" in opts.stdin && opts.stdin.isTTY) dockerArgs.push("-it");
      else dockerArgs.push("-i");
      if (opts.cwd) dockerArgs.push("-w", opts.cwd);
      dockerArgs.push(containerName, ...args);
      const proc = spawnImpl("docker", dockerArgs, { stdio: [opts.stdin, opts.stdout, opts.stderr] });
      proc.on("error", (error) => rejectPromise(new Error(`docker exec failed: ${error.message}`)));
      proc.on("close", (code) => resolvePromise({ exitCode: code ?? 0 }));
    });
  };
}

function copyFileInThrough(containerName, runDocker) {
  return (hostPath, sandboxPath) =>
    runDocker(["cp", hostPath, `${containerName}:${sandboxPath}`]).then(
      () => undefined,
      (error) => {
        throw new Error(`docker cp (in) failed: ${error.message}`);
      },
    );
}

function copyFileOutThrough(containerName, runDocker) {
  return (sandboxPath, hostPath) =>
    runDocker(["cp", `${containerName}:${sandboxPath}`, hostPath]).then(
      () => undefined,
      (error) => {
        throw new Error(`docker cp (out) failed: ${error.message}`);
      },
    );
}

function closeContainer(containerName, runDocker, unregisterShutdown) {
  return async () => {
    unregisterShutdown();
    for (const args of [["stop", containerName], ["rm", containerName]]) {
      try {
        await runDocker(args);
      } catch {}
    }
  };
}

export function makeHandle({ containerName, worktreePath, spawnImpl, maxOutputTailChars, unregisterShutdown, runDocker }) {
  const exec = (command, opts = {}) => {
    const args = execArgs(containerName, command, opts);
    return new Promise((resolvePromise, rejectPromise) => {
      const proc = spawnImpl("docker", args, {
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      });
      proc.on("error", (error) => {
        rejectPromise(new Error(`docker exec failed: ${error.message}`));
      });
      if (opts.stdin !== undefined) {
        proc.stdin.write(opts.stdin);
        proc.stdin.end();
      }
      if (opts.onLine) execWithLines(proc, opts, maxOutputTailChars, resolvePromise);
      else execWithChunks(proc, resolvePromise);
    });
  };
  return {
    worktreePath,
    exec,
    interactiveExec: interactiveExecIn(containerName, spawnImpl),
    copyFileIn: copyFileInThrough(containerName, runDocker),
    copyFileOut: copyFileOutThrough(containerName, runDocker),
    close: closeContainer(containerName, runDocker, unregisterShutdown),
  };
}
