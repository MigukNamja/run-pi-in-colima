import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runGateCommand } from "./afksync-bounded.mjs";

const PROBE = join(".github", "scripts", "egress-deny.mjs");

export function runpathArgvOverride(raw) {
  if (!raw) return null;
  try {
    const argv = JSON.parse(raw);
    return Array.isArray(argv) && argv.length > 0 && argv.every((a) => typeof a === "string") ? argv : null;
  } catch {
    return null;
  }
}

export function defaultRunpathGate() {
  const n = Number.parseInt(process.env?.AFK_RUNPATH_TIMEOUT_SECS ?? "", 10);
  const override = runpathArgvOverride(process.env?.AFK_RUNPATH_GATE_ARGV);
  return {
    argv: override ?? ["node", PROBE, "runpath", "--strict"],
    overridden: override !== null,
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : 300,
  };
}

function runpathRefusal(why, tail = null) {
  return {
    kind: "capability",
    repair:
      `the run-path egress gate refused: ${why} — the landing never ships a tree whose launch or sandbox setup is unproved with the network cut (#894), and a did-not-run outcome is a refusal, never a skip. ` +
      `With no deny rung that is the host's capability: install unshare (util-linux + iproute2) or docker with the repo's image. With a failing step the output names the download or dial; remove it from the run path. ` +
      `Re-run: node ${PROBE} runpath --strict. Nothing landed; the commits stay on the staging branch.`,
    mergeErr: tail,
    detail: `run-path egress gate: ${why}`,
  };
}

function passLine(gate, tail, startedAt) {
  const secs = Math.round((Date.now() - startedAt) / 1000);
  if (gate.overridden) return `AFK gate: runpath passed overridden (${secs}s)\n`;
  const rung = /\b(docker|unshare) rung\b/.exec(tail)?.[1];
  return `AFK gate: runpath passed under ${rung ? `${rung} rung` : "rung unknown"} (${secs}s)\n`;
}

export async function runRunpathGate({ root, gate, out = { write() {} } }) {
  if (!gate.overridden && !existsSync(join(root, PROBE))) return runpathRefusal(`${PROBE} does not exist in ${root}`);
  mkdirSync(join(root, "tmp"), { recursive: true });
  const logPath = join(root, "tmp", `afk-runpath-${process.pid}-${Date.now().toString(36)}.log`);
  const startedAt = Date.now();
  try {
    const step = await runGateCommand({ cwd: root, argv: gate.overridden ? gate.argv : [...gate.argv, "--root", root], timeoutSecs: gate.timeoutSecs, logPath });
    const { r, tail } = step;
    if (r.status === 0 && (gate.overridden || tail.includes("ok sandbox-setup"))) {
      out.write(passLine(gate, tail, startedAt));
      return null;
    }
    const why = r.timedOut
      ? `the probe exceeded the hard ${gate.timeoutSecs}s bound and was killed`
      : r.status === 0
        ? "the probe exited 0 without a sandbox-setup verdict"
        : r.status === -1
          ? `the probe could not run (${r.error})`
          : `the probe exited ${r.status}`;
    return runpathRefusal(why, tail);
  } finally {
    rmSync(logPath, { force: true });
  }
}
