import net from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { sockDir } from "../../harness/lib/sockroot.mjs";
import { join, resolve } from "node:path";

export const LADDER_SRC = resolve(import.meta.dirname, "..", "src", "herdr", "herdr-ladder.mjs");
export const PANE = "pane-ladder";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(cond, { timeoutMs = 2000, step = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await sleep(step);
  return cond();
}

export function fakeBroker(events) {
  let listening = true;
  return {
    broker: {
      pause() {
        events.push("pause");
      },
      resume() {
        events.push("resume");
      },
      isListening() {
        return listening;
      },
      async rebind() {
        events.push("rebind");
        listening = true;
        return true;
      },
    },
    setListening: (v) => {
      listening = v;
    },
  };
}

export function harness({ marker = null } = {}) {
  const dir = sockDir("herdrladder-");
  const markerPath = join(dir, "channel-state");
  if (marker !== null) writeFileSync(markerPath, marker);
  const events = [];
  let workingState = false;
  const { broker, setListening } = fakeBroker(events);
  const run = (args) => {
    events.push(args.join(" "));
    return "";
  };
  return {
    dir,
    markerPath,
    events,
    fakeBroker: broker,
    setWorking: (v) => {
      workingState = v;
    },
    setListening,
    run,
    opts(extra = {}) {
      return {
        broker,
        paneId: PANE,
        socketPath: "",
        markerPath,
        working: () => workingState,
        run,
        log: (l) => events.push(`log ${l}`),
        pollMs: 15,
        stabilizeMs: 60,
        ...extra,
      };
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const isReport = (e, src) => e.startsWith("pane report-agent") && e.includes(`--source ${src} --agent`);
export const isRelease = (e, src) => e.startsWith("pane release-agent") && e.includes(`--source ${src} --agent`);
export const reportsFor = (events, src) => events.filter((e) => isReport(e, src));
export const seqOf = (line) => Number(line.match(/--seq (\d+)/)[1]);

export function probeTarget(dir, name = "probe.sock") {
  const path = join(dir, name);
  const server = net.createServer(() => {});
  return new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(path, () => {
      server.removeListener("error", rej);
      res({ path, server });
    });
  });
}
