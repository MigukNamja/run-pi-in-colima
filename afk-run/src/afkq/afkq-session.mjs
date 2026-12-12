import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { STAGING_BRANCH } from "../afksync.mjs";
import { watchdogSandbox, streamWatch } from "../watchdogcapture.mjs";
import { OUTBOX_FILE } from "./afkq-constants.mjs";
import { postAgentNote } from "./afkq-gh.mjs";

const ACTION_MODES = ["ticket", "repair", "resync", "absorb", "stop"];

export function clearOutboxFor(action, outboxDir) {
  assert(ACTION_MODES.includes(action?.mode), `clearOutboxFor clears the outbox note of the session it is about, and nextAction named the mode ${JSON.stringify(action?.mode)}`);
  assert(typeof outboxDir === "string" && outboxDir.length > 0, `clearOutboxFor removes the ticket's note from ${JSON.stringify(outboxDir)}; the note's name is the path the session wrote to, and a missing directory would leave a stale note for the next attempt`);
  if (action.mode === "ticket") rmSync(join(outboxDir, OUTBOX_FILE(action.pick.issue.number)), { force: true });
}

export function postNoteFor({ action, ghFn, outboxDir, errOut }) {
  assert(ACTION_MODES.includes(action?.mode), `postNoteFor posts the outbox note of the session it is about, and the action named the mode ${JSON.stringify(action?.mode)}`);
  if (action.mode !== "ticket") return null;
  const number = action.pick.issue.number;
  assert(Number.isInteger(number) && number > 0, `postNoteFor posts the note the session wrote for ticket ${JSON.stringify(number)}, and the outbox names its notes by ticket number`);
  return () => postAgentNote({ gh: ghFn, outboxDir, number, errOut });
}

export function boundaryViaFor(mode) {
  assert(ACTION_MODES.includes(mode), `boundaryViaFor names how this session's commits reach the host branch, and the mode it was handed is ${JSON.stringify(mode)}`);
  const via = mode === "absorb" ? "absorb" : null;
  assert(via === null || via === "absorb", `boundaryViaFor told the boundary the session lands by ${JSON.stringify(via)}, and state.boundaryVia only ever carries "absorb" or nothing`);
  return via;
}

export function sessionLogPath(root) {
  assert(typeof root === "string" && root.length > 0, `the session's log is written under the repo root ${JSON.stringify(root)}, inside .sandcastle/logs/`);
  const name = STAGING_BRANCH.replace(/[/\\:*?"<>|]/g, "-");
  assert(!name.includes("/"), `sessionLogPath names the log after ${STAGING_BRANCH}, and the sanitised name ${JSON.stringify(name)} still carries a path separator, so the log would land outside .sandcastle/logs`);
  return join(root, ".sandcastle", "logs", `${name}.log`);
}

export async function runSession({ run, agent, sandbox, maxIterations, env, prompt, hooks, root = null, onEvent = null }) {
  let runResult = null;
  let rejected = null;
  const watch = streamWatch();
  const provider = watchdogSandbox({ provider: sandbox, watch });
  assert(typeof run === "function", `runSession starts the ${JSON.stringify(agent)} session on the watched sandbox and calls the runner with it; the runner arrived as ${typeof run}`);
  assert(watch.events === 0, `runSession hands the runner a sandbox the stream watchdog observes from the first event, and this watch had already seen ${watch.events}; the rejection evidence is measured against a watch that is silent until this session speaks`);
  const logging =
    root && onEvent
      ? {
          type: "file",
          path: sessionLogPath(root),
          onAgentStreamEvent: (event) => {
            watch.event(event);
            onEvent(event);
          },
        }
      : null;
  try {
    runResult = await run({
      agent,
      sandbox: provider,
      maxIterations,
      branchStrategy: { type: "branch", branch: STAGING_BRANCH },
      env,
      prompt,
      hooks,
      ...(logging ? { logging } : {}),
    });
  } catch (err) {
    rejected = err;
  }
  return { runResult, rejected, watch };
}
