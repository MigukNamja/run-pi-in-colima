import { spawn } from "node:child_process";

export async function attachAndExit(attachTarget: string, herdrLadder: { stop(): void } | undefined, socketArgs: string[]) {
  console.error(
    `==> Attaching to the live pi session in sandbox ${attachTarget} — detach with Ctrl-b d. (Resume flags/initial prompt ignored; the running TUI wins.)`,
  );
  const code = await new Promise<number>((resolve) => {
    const p = spawn(
      "docker",
      [
        "exec",
        "-it",
        "-e",
        `TERM=${process.env.TERM || "xterm-256color"}`,
        "-w",
        "/home/agent/workspace",
        attachTarget,
        ...socketArgs,
        "attach",
        "-t",
        "pi-work",
      ],
      { stdio: "inherit" },
    );
    p.on("close", (c) => resolve(c ?? 1));
  });
  herdrLadder?.stop();
  process.exit(code);
}
