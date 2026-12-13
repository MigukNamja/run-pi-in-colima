import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { clearInterval, setInterval } from "node:timers";

const CPU_CAP_SECS = 1800;
const TMP_CEILING_MB = 4096;
const DISK_POLL_SECS = 15;
const OOM_RE = /JavaScript heap out of memory|[Aa]llocation failed|std::bad_alloc|Cannot allocate memory/;

const posInt = (raw, fallback) => {
  assert(typeof fallback === "number" && Number.isFinite(fallback), `posInt falls back to ${fallback} when ${JSON.stringify(raw)} is not a positive whole number; the default is the limit the suite actually runs under, so one that is not a number leaves every shard uncapped`);
  const n = Number(raw);
  const out = Number.isInteger(n) && n > 0 ? n : fallback;
  assert(Number.isFinite(out), `${JSON.stringify(raw)} resolved to ${out}; the caller writes that value into a ulimit line, and a value that is not a number is a shell error rather than a cap`);
  return out;
};

export const cpuCapSecs = (env = process.env) => {
  const secs = posInt(env.SUITE_CPU_CAP_SECS, CPU_CAP_SECS);
  assert(Number.isInteger(secs), `SUITE_CPU_CAP_SECS resolved to ${secs}; ulimit -t counts whole seconds, and a fractional cap is refused by the shell before the shard starts`);
  assert(secs >= 1, `SUITE_CPU_CAP_SECS resolved to ${secs}; a cap below one second sends SIGXCPU to a test the moment it starts, and every shard reads as a busy loop`);
  return secs;
};

export const tmpCeilingMb = (env = process.env) => {
  const mb = posInt(env.SUITE_TMP_CEILING_MB, TMP_CEILING_MB);
  assert(Number.isFinite(mb), `SUITE_TMP_CEILING_MB resolved to ${mb}; diskVerdict compares the suite tmp's size against it, and a value that is not a number never crosses`);
  assert(mb > 0, `SUITE_TMP_CEILING_MB resolved to ${mb}; at zero or less the first byte the suite writes trips the cap and both shards are killed`);
  return mb;
};

export const memCapMb = (env = process.env) => {
  const mb = posInt(env.SUITE_MEM_CAP_MB, 0);
  assert(Number.isInteger(mb), `SUITE_MEM_CAP_MB resolved to ${mb}; capWrap multiplies it by 1024 into a ulimit -v argument, and a fractional megabyte is refused by the shell`);
  assert(mb >= 0, `SUITE_MEM_CAP_MB resolved to ${mb}; zero means no cap and capWrap omits the limit, and a negative one would be handed to ulimit as a negative byte count`);
  return mb;
};

export const memoryNote = (env = process.env, platform = process.platform) => {
  assert(typeof platform === "string" && platform !== "", `memoryNote is asked whether ${JSON.stringify(platform)} enforces RLIMIT_AS; the run prints this line per shard, and a platform it cannot name reads as no note at all`);
  if (platform === "linux") return null;
  const note = `test-parallel: memory cap unavailable on ${platform} (RLIMIT_AS is not enforced); no memory cap applied`;
  assert(note.includes(platform), `${JSON.stringify(note)} is the line printed for ${platform}; it names the host whose RLIMIT_AS is not enforced, and a note naming another platform sends the reader to the wrong machine`);
  return note;
};

export const capWrap = (argv, env = process.env, platform = process.platform) => {
  assert(Array.isArray(argv) && argv.length > 0, `capWrap wraps ${JSON.stringify(argv)} in sh -c around exec "$@"; an empty argv execs nothing, the wrapper exits 0 and the shard reports a clean run that never started`);
  assert(argv.every((a) => typeof a === "string"), `capWrap hands ${JSON.stringify(argv.filter((a) => typeof a !== "string"))} to exec as arguments; execve stringifies each one, so a number or an object runs a command that is not the one the caller named`);
  const cpu = cpuCapSecs(env);
  const mem = platform === "linux" ? memCapMb(env) : 0;
  const lines = [`ulimit -S -t ${cpu}`, `ulimit -H -t ${cpu + 5}`];
  if (mem) lines.push(`ulimit -v ${mem * 1024}`);
  lines.push('exec "$@"');
  return { argv: ["/bin/sh", "-c", lines.join("; "), "sh", ...argv], notes: [memoryNote(env, platform)].filter(Boolean) };
};

export const capVerdict = ({ output, env = process.env, platform = process.platform }) => {
  assert(typeof output === "string", `capVerdict reads ${output === undefined ? "nothing" : `${output.length} characters`} of a shard's output for the two cap signatures; the caller concatenates the shard's stdout and stderr, and a non-string reads as no signature and a capped shard is reported as an ordinary failure`);
  assert(typeof platform === "string" && platform !== "", `capVerdict is told the output came from ${JSON.stringify(platform)}; the memory-cap arm is linux-only, and a platform it cannot name reads as another OS and an out-of-memory shard names no cap`);
  if (/SIGXCPU/.test(output)) return `test-parallel: CPU CAP — a test process used more than SUITE_CPU_CAP_SECS=${cpuCapSecs(env)}s of CPU (ulimit -t, SIGXCPU); a busy loop, not an I/O hang`;
  if (platform === "linux" && memCapMb(env) && OOM_RE.test(output)) return `test-parallel: MEMORY CAP — a test process hit SUITE_MEM_CAP_MB=${memCapMb(env)} (ulimit -v) and ran out of memory`;
  return null;
};

export const dirSizeMb = (dir) => {
  assert(typeof dir === "string" && dir !== "", `dirSizeMb asks du to measure ${JSON.stringify(dir)}; an empty path measures the working directory, and the disk cap would then read the repository as suite tmp`);
  const r = spawnSync("du", ["-sk", dir], { encoding: "utf8", timeout: 30000 });
  const kb = Number((r.stdout || "").split(/\s/)[0]);
  assert(Number.isFinite(kb) || r.status !== 0, `du exited ${r.status} on ${dir} and its first field read as ${JSON.stringify((r.stdout || "").split(/\s/)[0])}; the kilobyte count is the number the disk cap compares against the ceiling, and one that is not a number reads as a tmp that never grows`);
  return Number.isFinite(kb) ? kb / 1024 : 0;
};

export const diskVerdict = (mb, env = process.env) => {
  const ceiling = tmpCeilingMb(env);
  assert(Number.isFinite(mb) && mb >= 0, `diskVerdict was asked whether ${mb} MB of suite tmp is over the ceiling; dirSizeMb reports a size, and a value that is not a number compares false against every ceiling`);
  assert(ceiling > 0, `SUITE_TMP_CEILING_MB resolved to ${ceiling}; at zero or less the first byte the suite writes trips the cap and both shards are killed`);
  return mb > ceiling ? `test-parallel: DISK CAP — suite tmp grew to ${Math.round(mb)} MB, over SUITE_TMP_CEILING_MB=${ceiling}; killing the shards (a runaway writer, not a hang)` : null;
};

export const startDiskCap = ({ dir, onBreach, env = process.env, intervalSecs = DISK_POLL_SECS, size = dirSizeMb }) => {
  assert(typeof dir === "string" && dir !== "" && typeof onBreach === "function", `startDiskCap measures ${JSON.stringify(dir)} on a timer and hands the breach line to onBreach; a missing handler drops the one line that says why the shards were killed`);
  assert(Number.isFinite(intervalSecs) && intervalSecs > 0, `startDiskCap polls every ${intervalSecs}s; a non-positive interval runs du as fast as the event loop turns, which is its own load on the machine the suite is measuring`);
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
