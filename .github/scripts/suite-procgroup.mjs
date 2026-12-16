import assert from "node:assert/strict";
import { readProcs, treeMembers } from "./domainslib/procsample.mjs";

export const treeKill = (rootPid, signal, procs) => {
  assert(Number.isInteger(rootPid) && rootPid > 0, `treeKill walks the tree rooted on ${rootPid} to signal each member; a pid that is not a positive whole number roots the walk on nothing, so every descendant is skipped in silence and the shard's children outlive the run`);
  assert(typeof signal === "string" && signal !== "", `treeKill signals each of its ${rootPid}'s members with ${JSON.stringify(signal)}; a name process.kill does not know throws on the first member and the rest of the tree is never signalled`);
  assert(procs === null || Array.isArray(procs), `treeKill was handed ${procs === null ? "no process table" : typeof procs} to walk; a null table means the platform gave no listing and the caller then falls back to signalling the shard alone`);
  if (!procs) return { signalled: 0, alreadyGone: 0 };
  const members = treeMembers(rootPid, procs);
  let signalled = 0;
  let alreadyGone = 0;
  for (const member of members) {
    try {
      process.kill(member.pid, signal);
      signalled += 1;
    } catch {
      alreadyGone += 1;
    }
  }
  assert(signalled + alreadyGone === members.length, `treeKill counted ${signalled} signalled and ${alreadyGone} refused for the ${members.length} members of pid ${rootPid}'s tree; a member in neither count left the loop without a verdict, so the walk stopped early and a descendant was never signalled`);
  return { signalled, alreadyGone };
};

export const killGroupPid = (pid, signal = "SIGKILL") => {
  assert(Number.isInteger(pid) && pid > 0, `killGroupPid signals the group -${pid} a bounded child leads through detached, and a pid that is not a positive whole number negates onto an arbitrary group: either the run's descendants outlive the bound or an unrelated process is signalled`);
  assert(typeof signal === "string" && signal !== "", `killGroupPid signals ${pid}'s group with ${JSON.stringify(signal)}; a name process.kill does not know throws inside the kill, and the caller's deadline path then reports nothing about a run whose descendants are still alive`);
  try {
    process.kill(-pid, signal);
    return true;
  } catch (e) {
    if (e?.code !== "ESRCH") {
      process.stderr.write(`suite: could not signal the group -${pid} with ${signal}: ${e?.message ?? e}; the group already dispersed is normal, anything else names a leak instead of throwing past the verdict`);
    }
    return false;
  }
};

export const killGroup = (child, signal = "SIGKILL") => {
  if (!child?.pid) return;
  assert(Number.isInteger(child.pid) && child.pid > 0, `killGroup signals -${child.pid} to reach the shard's process group; spawn hands it a pid that is a positive whole number once the shard is up, and a negative or fractional pid would negate onto an arbitrary process — or throw where the catch below masks a shard left alive`);
  assert(typeof signal === "string" && signal !== "", `killGroup hands ${JSON.stringify(signal)} to process.kill as the signal name; killGroups forwards whatever its caller gave, and a name that is not a non-empty string throws inside the kill, the fallback throws too, and the shard's group survives the reap`);
  treeKill(child.pid, signal, readProcs());
  if (!killGroupPid(child.pid, signal)) {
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
  assert(children.every((c) => typeof c?.kill === "function"), `reapOnSignals registers handlers that kill each of the ${children.length} shard handles, and an element without a kill would throw partway through the reap, leaving the shards it already signalled dead and the rest running`);
  process.on("exit", () => killGroups(children));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      killGroups(children);
      process.removeAllListeners(sig);
      process.kill(process.pid, sig);
    });
  }
};
