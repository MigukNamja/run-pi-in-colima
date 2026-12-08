import { readFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { resolve } from "node:path";

export function fsTypeOf(path, mountinfo) {
  const target = resolve(path);
  let best = null;
  for (const line of mountinfo.split("\n")) {
    const [left, right] = line.split(" - ");
    if (!right) continue;
    const point = left.split(" ")[4];
    const covers = target === point || target.startsWith(point === "/" ? "/" : `${point}/`);
    if (covers && (best === null || point.length >= best.point.length)) best = { point, type: right.split(" ")[0] };
  }
  return best ? best.type : "unknown";
}

function readMountinfo() {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return "";
  }
}

export function gitEnvNames(env = process.env) {
  const names = Object.keys(env).filter((key) => key.startsWith("GIT_")).sort();
  return names.length > 0 ? names.join(" ") : "none";
}

export function hostPrint(root, env = process.env, mountinfo = readMountinfo()) {
  const [one, five] = loadavg();
  return [
    `# host: cpus=${cpus().length} load1=${one.toFixed(2)} load5=${five.toFixed(2)}`,
    `# git-env: ${gitEnvNames(env)}`,
    `# fs: root=${fsTypeOf(root, mountinfo)} tmp=${fsTypeOf(env.TMPDIR || tmpdir(), mountinfo)}`,
  ];
}

export function timedOutTests(logText) {
  const names = [];
  let last = "";
  for (const line of logText.split("\n")) {
    const failed = /^\s*not ok \d+ - (.*)$/.exec(line);
    if (failed) last = failed[1];
    if (/failureType: '?testTimeoutFailure'?/.test(line)) names.push(last);
  }
  return names;
}

export function timeoutDiagnosis(logText, loadNow = loadavg()[0]) {
  const names = timedOutTests(logText);
  if (names.length === 0) return null;
  const started = /^# host: cpus=(\d+) load1=([\d.]+)/m.exec(logText);
  const was = started ? `${started[2]} on ${started[1]} cpus` : "unrecorded";
  const shown = names.slice(0, 5).join("; ");
  return `${names.length} test(s) hit the per-test deadline (${shown}) — load1 at start ${was}, at failure ${loadNow.toFixed(2)}; a deadline is a load or I/O reading, never raised as the repair (#1578)`;
}
