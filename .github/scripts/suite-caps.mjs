import { spawnSync } from "node:child_process";
import { clearInterval, setInterval } from "node:timers";

const CPU_CAP_SECS = 1800;
const TMP_CEILING_MB = 4096;
const DISK_POLL_SECS = 15;
const OOM_RE = /JavaScript heap out of memory|[Aa]llocation failed|std::bad_alloc|Cannot allocate memory/;

const posInt = (raw, fallback) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const cpuCapSecs = (env = process.env) => posInt(env.SUITE_CPU_CAP_SECS, CPU_CAP_SECS);
export const tmpCeilingMb = (env = process.env) => posInt(env.SUITE_TMP_CEILING_MB, TMP_CEILING_MB);
export const memCapMb = (env = process.env) => posInt(env.SUITE_MEM_CAP_MB, 0);

export const memoryNote = (env = process.env, platform = process.platform) => {
  if (platform === "linux") return null;
  return `test-parallel: memory cap unavailable on ${platform} (RLIMIT_AS is not enforced); no memory cap applied`;
};

export const capWrap = (argv, env = process.env, platform = process.platform) => {
  const cpu = cpuCapSecs(env);
  const mem = platform === "linux" ? memCapMb(env) : 0;
  const lines = [`ulimit -S -t ${cpu}`, `ulimit -H -t ${cpu + 5}`];
  if (mem) lines.push(`ulimit -v ${mem * 1024}`);
  lines.push('exec "$@"');
  return { argv: ["/bin/sh", "-c", lines.join("; "), "sh", ...argv], notes: [memoryNote(env, platform)].filter(Boolean) };
};

export const capVerdict = ({ output, env = process.env, platform = process.platform }) => {
  if (/SIGXCPU/.test(output)) return `test-parallel: CPU CAP — a test process used more than SUITE_CPU_CAP_SECS=${cpuCapSecs(env)}s of CPU (ulimit -t, SIGXCPU); a busy loop, not an I/O hang`;
  if (platform === "linux" && memCapMb(env) && OOM_RE.test(output)) return `test-parallel: MEMORY CAP — a test process hit SUITE_MEM_CAP_MB=${memCapMb(env)} (ulimit -v) and ran out of memory`;
  return null;
};

export const dirSizeMb = (dir) => {
  const r = spawnSync("du", ["-sk", dir], { encoding: "utf8", timeout: 30000 });
  const kb = Number((r.stdout || "").split(/\s/)[0]);
  return Number.isFinite(kb) ? kb / 1024 : 0;
};

export const diskVerdict = (mb, env = process.env) =>
  mb > tmpCeilingMb(env) ? `test-parallel: DISK CAP — suite tmp grew to ${Math.round(mb)} MB, over SUITE_TMP_CEILING_MB=${tmpCeilingMb(env)}; killing the shards (a runaway writer, not a hang)` : null;

export const startDiskCap = ({ dir, onBreach, env = process.env, intervalSecs = DISK_POLL_SECS, size = dirSizeMb }) => {
  const timer = setInterval(() => {
    const verdict = diskVerdict(size(dir), env);
    if (verdict) {
      clearInterval(timer);
      onBreach(verdict);
    }
  }, intervalSecs * 1000);
  timer.unref();
  return { stop: () => clearInterval(timer) };
};
