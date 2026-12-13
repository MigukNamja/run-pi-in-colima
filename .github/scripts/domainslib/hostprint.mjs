import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { resolve } from "node:path";

export function fsTypeOf(path, mountinfo) {
  assert(
    typeof path === "string" && path !== "",
    `fsTypeOf resolves ${JSON.stringify(path)} against the mount table, and an empty path resolves to this process's directory — the log would name the wrong filesystem for the run`,
  );
  assert(
    typeof mountinfo === "string",
    `fsTypeOf splits ${typeof mountinfo} on newlines to find the mount that covers the path; a non-string would throw inside the host line the suite log opens with`,
  );
  const target = resolve(path);
  let best = null;
  for (const line of mountinfo.split("\n")) {
    const [left, right] = line.split(" - ");
    if (!right) continue;
    const point = left.split(" ")[4];
    const covers = target === point || target.startsWith(point === "/" ? "/" : `${point}/`);
    if (covers && (best === null || point.length >= best.point.length)) best = { point, type: right.split(" ")[0] };
  }
  const type = best ? best.type : "unknown";
  assert(
    type !== "",
    `the mount table named no filesystem for ${target}, and an empty type would print as "# fs: root=" — a diagnosis that reads as a missing line rather than an unknown mount`,
  );
  return type;
}

export function gitEnvNames(env = process.env) {
  assert(
    env !== null && typeof env === "object",
    `gitEnvNames lists the keys of ${typeof env}, and Object.keys on a non-object throws — the host line the suite log opens with would never be written`,
  );
  const names = Object.keys(env).filter((key) => key.startsWith("GIT_")).sort();
  assert(
    names.every((name) => name.startsWith("GIT_")),
    `gitEnvNames prints names and never values, because a GIT_DIR value is a path into another tree; one non-GIT_ name here would put an unrelated variable in a log that is posted to a ticket`,
  );
  return names.length > 0 ? names.join(" ") : "none";
}

export function hostPrint(root, env = process.env, mountinfo) {
  assert(
    typeof root === "string" && root !== "",
    `hostPrint names the filesystem of ${JSON.stringify(root)}, and an empty root would resolve to this process's directory and print the fs of whatever repo the caller stood in`,
  );
  let mounts = mountinfo;
  if (mounts === undefined) {
    try {
      mounts = readFileSync("/proc/self/mountinfo", "utf8");
    } catch {
      mounts = "";
    }
  }
  const [one, five] = loadavg();
  assert(
    Number.isFinite(one) && Number.isFinite(five),
    `the host reported load1=${one} load5=${five}; toFixed on a non-number throws, and a load reading is the one thing this line exists to record`,
  );
  const head = `# host: cpus=${cpus().length} load1=${one.toFixed(2)} load5=${five.toFixed(2)}`;
  assert(
    /^# host: cpus=\d+ load1=[\d.]+ load5=[\d.]+$/.test(head),
    `timeoutDiagnosis reads the load the suite started under back out of "${head}", and a line that does not match parses as no load at all — the diagnosis would say "unrecorded"`,
  );
  return [
    head,
    `# git-env: ${gitEnvNames(env)}`,
    `# fs: root=${fsTypeOf(root, mounts)} tmp=${fsTypeOf(env.TMPDIR || tmpdir(), mounts)}`,
  ];
}

export function timedOutTests(logText) {
  assert(
    typeof logText === "string",
    `timedOutTests splits ${typeof logText} into lines, and the diagnosis runs it over the log of a run that just failed — split() on a non-string would throw there and replace the diagnosis with a traceback`,
  );
  const names = [];
  let last = "";
  for (const line of logText.split("\n")) {
    const failed = /^\s*not ok \d+ - (.*)$/.exec(line);
    if (failed) {
      assert(
        typeof failed[1] === "string",
        `the TAP failure line "${line}" carries ${typeof failed[1]} where its capture group holds the test name, and every timeout below it would be reported as unnamed`,
      );
      last = failed[1];
    }
    if (/failureType: '?testTimeoutFailure'?/.test(line)) names.push(last);
  }
  return names;
}

export function timeoutDiagnosis(logText, loadNow = loadavg()[0]) {
  assert(
    Number.isFinite(loadNow),
    `the diagnosis ends with the load at failure, ${loadNow}, and toFixed on a non-number throws — a machine with no load average would turn a timeout report into a crash`,
  );
  const names = timedOutTests(logText);
  if (names.length === 0) return null;
  const started = /^# host: cpus=(\d+) load1=([\d.]+)/m.exec(logText);
  assert(
    started !== null || !logText.includes("# host: cpus="),
    `the log carries a host line the diagnosis did not parse, so it would report the load as unrecorded although the run measured it — the two spellings of "# host:" have drifted apart`,
  );
  const was = started ? `${started[2]} on ${started[1]} cpus` : "unrecorded";
  const shown = names.slice(0, 5).join("; ");
  return `${names.length} test(s) hit the per-test deadline (${shown}) — load1 at start ${was}, at failure ${loadNow.toFixed(2)}; a deadline is a load or I/O reading, never raised as the repair (#1578)`;
}
