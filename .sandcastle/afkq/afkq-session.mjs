import { rmSync } from "node:fs";
import { join } from "node:path";
import { STAGING_BRANCH } from "../afksync.mjs";
import { watchdogSandbox, streamWatch } from "../watchdogcapture.mjs";
import { OUTBOX_FILE } from "./afkq-constants.mjs";
import { postAgentNote } from "./afkq-gh.mjs";

export function clearOutboxFor(action, outboxDir) {
  if (action.mode === "ticket") rmSync(join(outboxDir, OUTBOX_FILE(action.pick.issue.number)), { force: true });
}

export function postNoteFor({ action, ghFn, outboxDir, errOut }) {
  return action.mode === "ticket" ? () => postAgentNote({ gh: ghFn, outboxDir, number: action.pick.issue.number, errOut }) : null;
}

export function boundaryViaFor(mode) {
  return mode === "absorb" ? "absorb" : null;
}

export function sessionLogPath(root) {
  return join(root, ".sandcastle", "logs", `${STAGING_BRANCH.replace(/[/\\:*?"<>|]/g, "-")}.log`);
}

export async function runSession({ run, agent, sandbox, maxIterations, env, prompt, hooks, root = null, onEvent = null }) {
  let runResult = null;
  let rejected = null;
  const watch = streamWatch();
  const provider = watchdogSandbox({ provider: sandbox, watch });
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
