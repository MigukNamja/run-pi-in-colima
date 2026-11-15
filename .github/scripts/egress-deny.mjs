/**
 * Seam: the test phase's subprocess-level egress deny (#568). The in-process
 * guard (test/lib/netguard.cjs, #567) only sees dials made from the test
 * runner itself; a suite that shells out to curl/gh/git dials around it. This
 * module is the second layer: it wraps the phase's subprocesses so the kernel
 * denies egress, using a probe-cached ladder — an already-active deny (the
 * marker RPI_EGRESS_DENIED_NS), the RPI_TEST_EGRESS=1 opt-out, unshare(2)
 * network namespaces, docker --network none in one of the repo's own images,
 * and otherwise "none": the callers print one loud line and run under the
 * in-process guard alone, except the landing gate, which refuses (fail
 * closed). The docker rung mounts the tree at /home/agent/workspace so a
 * servedBy requires[] path (ADR-0049) resolves through the image's baked
 * tree exactly as it does in the sandbox, and tmpfs-shadows the local copy.
 * The container's environment is built from scratch as an allowlist (#615):
 * the pins (HOME, TMPDIR, the C.UTF-8 locale, the safe.directory triple, the
 * marker, CI) plus the named forwards in FORWARDED_ENV, each carrying its
 * reason as data — every other host key is dropped, and one bounded stderr
 * line names what was dropped, by key only, once per wrapping driver.
 * Deny never wraps provisioning: npm ci and the mirror's deps step run
 * outside it by construction. Pin: test/noegress.test.mjs.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MARKER_ENV = "RPI_EGRESS_DENIED_NS";
export const OPTOUT_ENV = "RPI_TEST_EGRESS";
export const AFK_IMAGE = "sandcastle:run-pi-in-colima-afk";
export const INT_IMAGE = "sandcastle:run-pi-in-colima";
export const CONTAINER_ALIAS = "/home/agent/workspace";
export const CONTAINER_NAME_PREFIX = "sandcastle-egress-";
let containerSeq = 0;
const DOCKER_TMPFS_OPTS = "rw,noexec,nosuid,size=1073741824,mode=1777";
const PROBE_TIMEOUT_MS = 10000;
const MANIFEST = "domains.json";

export function q(s) {
  return `'${String(s).replaceAll("'", `'\\''`)}'`;
}

function secretSafeKey(key) {
  return !/token|secret|password|credential|api[-_]?key|^aws_|_key$/i.test(key);
}

function boundedSpawnSync(deps, argv, opts = {}) {
  return deps.spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? PROBE_TIMEOUT_MS,
    ...opts.spawn,
  });
}

function gitField(deps, args, cwd) {
  const r = boundedSpawnSync(deps, ["git", ...args], { spawn: { cwd } });
  return r.status === 0 ? r.stdout.trim() : null;
}

function unshareProbeErr(deps) {
  const r = boundedSpawnSync(deps, ["unshare", "-n", "sh", "-c", "ip link set lo up"]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `exited ${r.status}${r.stderr ? `: ${String(r.stderr).trim().split("\n")[0]}` : ""}`;
  return null;
}

function dockerProbeErr(deps) {
  const r = boundedSpawnSync(deps, ["docker", "version", "--format", "{{.Server.Version}}"]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `exited ${r.status}${r.stderr ? `: ${String(r.stderr).trim().split("\n")[0]}` : ""}`;
  return null;
}

function imageProbeErr(deps, image) {
  const r = boundedSpawnSync(deps, ["docker", "image", "inspect", image]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `not present locally`;
  return null;
}

function pickImage(deps) {
  return [AFK_IMAGE, INT_IMAGE].find((image) => imageProbeErr(deps, image) === null) ?? null;
}

function containerPlatform(deps) {
  const r = boundedSpawnSync(deps, ["docker", "version", "--format", "{{.Server.Arch}}"]);
  if (r.status !== 0) return null;
  const arch = String(r.stdout).trim();
  return arch === "arm64" || arch === "aarch64" ? "linux-arm64" : arch === "amd64" || arch === "x86_64" ? "linux-x64" : null;
}

export function servedShadows(root, readManifest) {
  let manifest;
  try {
    manifest = JSON.parse(readManifest(join(root, MANIFEST)));
  } catch {
    return [];
  }
  const seen = new Set();
  for (const domain of manifest.domains ?? []) {
    for (const need of domain.requires ?? []) {
      if (need && typeof need.path === "string" && need.path && need.servedBy) seen.add(need.path);
    }
  }
  return [...seen].sort();
}

function freshContainerName() {
  return `${CONTAINER_NAME_PREFIX}${process.pid}-${(++containerSeq & 0xffff).toString(16).padStart(4, "0")}`;
}

function mountVisibilityErr(deps, image, root) {
  const r = boundedSpawnSync(deps, [
    "docker",
    "run",
    "--rm",
    "--network",
    "none",
    "-v",
    `${root}:${CONTAINER_ALIAS}`,
    "-w",
    CONTAINER_ALIAS,
    "--entrypoint",
    "/usr/bin/env",
    image,
    "sh",
    "-c",
    `test -e ${CONTAINER_ALIAS}/.git`,
  ]);
  if (r.error) return `${r.error.code ?? ""} ${r.error.message}`.trim();
  if (r.status !== 0) return `the tree at ${root} is not visible inside the container — the bind mount came up empty`;
  return null;
}

export function containerOwnerPid(name) {
  const m = String(name).match(new RegExp(`^${CONTAINER_NAME_PREFIX}(\\d+)-`));
  return m ? Number(m[1]) : null;
}

export function ownerAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

export function reapableNames(names, ownPid = process.pid, alive = ownerAlive) {
  const stale = [];
  for (const name of names) {
    const pid = containerOwnerPid(name);
    if (pid === null) continue;
    if (pid !== ownPid && alive(pid)) continue;
    stale.push(name);
  }
  return stale;
}

export function reaperOk(deps) {
  const ps = boundedSpawnSync(deps, ["docker", "ps", "-a", "--filter", `name=${CONTAINER_NAME_PREFIX}`, "--format", "{{.Names}}"]);
  if (ps.status !== 0 || !ps.stdout.trim()) return false;
  for (const name of reapableNames(ps.stdout.trim().split("\n"))) {
    boundedSpawnSync(deps, ["docker", "rm", "-f", name]);
  }
  return true;
}

function denyPlanProbe(env, deps) {
  if (env[MARKER_ENV]) {
    return { mode: "marker", mechanism: String(env[MARKER_ENV]), probe: {} };
  }
  if (env[OPTOUT_ENV] === "1") {
    return { mode: "optout", mechanism: null, probe: {} };
  }
  const probe = { unshare: unshareProbeErr(deps), docker: dockerProbeErr(deps), image: null };
  if (probe.unshare === null) {
    return { mode: "unshare", mechanism: "unshare", probe };
  }
  if (probe.docker !== null) {
    return { mode: "none", mechanism: null, probe };
  }
  const image = pickImage(deps);
  if (!image) {
    probe.image = `none of ${AFK_IMAGE}, ${INT_IMAGE} is present locally`;
    return { mode: "none", mechanism: null, probe };
  }
  const root = gitField(deps, ["rev-parse", "--show-toplevel"], env.PWD ?? process.cwd());
  if (!root) {
    probe.docker = `cwd is not inside a git tree`;
    return { mode: "none", mechanism: null, probe };
  }
  const visibility = mountVisibilityErr(deps, image, root);
  if (visibility) {
    probe.docker = visibility;
    return { mode: "none", mechanism: null, probe };
  }
  return { mode: "docker", image, root, probe };
}

function dockerPlan(image, root, probe, env, deps) {
  const commonTop = gitField(deps, ["rev-parse", "--path-format=absolute", "--git-common-dir"], root);
  const commonTopdir = commonTop ? commonTop.replace(/\/\.git$/, "") : root;
  const shadows = servedShadows(root, (p) => readFileSync(p, "utf8"));
  return {
    mode: "docker",
    mechanism: "docker",
    image,
    root,
    cwd: env.PWD ?? process.cwd(),
    aliasMount: root === CONTAINER_ALIAS ? false : true,
    workdir: root === CONTAINER_ALIAS ? root : CONTAINER_ALIAS,
    scriptsRoot: join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
    extraMount: commonTopdir && commonTopdir !== root ? commonTopdir : null,
    containerPlatform: containerPlatform(deps),
    shadows,
    containerName: freshContainerName(),
    probe,
  };
}

export function denyPlan(env = process.env, deps = { spawnSync }) {
  const head = denyPlanProbe(env, deps);
  if (head.mode !== "docker") return head;
  return dockerPlan(head.image, head.root, head.probe, env, deps);
}

export function planForTree(root, env = process.env, deps = { spawnSync }) {
  return denyPlan({ ...env, PWD: root }, deps);
}

export function denyChildEnv(plan, base = process.env) {
  if (plan.mode === "marker" || plan.mode === "unshare" || plan.mode === "docker") {
    return { ...base, [MARKER_ENV]: plan.mechanism };
  }
  return { ...base };
}

export function unavailableLine(plan) {
  const parts = [];
  if (plan.probe.unshare) parts.push(`unshare: ${plan.probe.unshare}`);
  if (plan.probe.docker) parts.push(`docker: ${plan.probe.docker}`);
  if (plan.probe.image) parts.push(`image: ${plan.probe.image}`);
  return `egress deny: UNAVAILABLE — ${parts.join("; ")} — the test phase runs with the in-process guard only (#568)`;
}

export function bannerLine(plan) {
  if (plan.mode === "unshare") return `egress deny: active (unshare) — the test phase's subprocesses cannot reach the network (#568)`;
  if (plan.mode === "docker") return `egress deny: active (docker --network none, image ${plan.image}) — the test phase's subprocesses cannot reach the network (#568)`;
  if (plan.mode === "marker") return `egress deny: an outer wrap is already active (mechanism: ${plan.mechanism}) — running unwrapped inside it`;
  if (plan.mode === "optout") return `egress deny: disarmed by ${OPTOUT_ENV}=1 — subprocess egress is allowed for marked suites`;
  return unavailableLine(plan);
}

export function rungLine(plan) {
  if (plan.mode === "docker") return `egress deny: docker rung — image ${plan.image} — rooted at ${plan.root}`;
  if (plan.mode === "unshare") return `egress deny: unshare rung — plan.root is unused in this mode (no tree is mounted)`;
  if (plan.mode === "marker") {
    return `egress deny: marker — outer wrap (mechanism: ${plan.mechanism}) already active — this run builds no rung — a green here exercises the outer wrap, not the docker rung`;
  }
  if (plan.mode === "optout") return `egress deny: optout — disarmed by ${OPTOUT_ENV}=1 — no rung is built`;
  return unavailableLine(plan);
}

const CONTAINER_LOCALE = "C.UTF-8";

const CONTAINER_PINS = [
  ["HOME", "/tmp"],
  ["TMPDIR", "/tmp"],
  ["LANG", CONTAINER_LOCALE],
  ["LC_ALL", CONTAINER_LOCALE],
];

const PINNED_KEYS = new Set([...CONTAINER_PINS.map(([key]) => key), "CI", MARKER_ENV]);

export const FORWARDED_ENV = [
  {
    key: "NODE_OPTIONS",
    because: "the suite guard's --require preload rides it; its path is inside the mounted trees, so the guard resolves inside the container (ADR-0053 §3)",
  },
  {
    key: "VERIFY_LOG",
    because: "the whole-tree gate hands the in-container verify run its TAP log path, which names a file under the mounted main tree",
  },
  {
    key: "ESBUILD_BINARY_PATH",
    because: "rewritten to the container platform's sibling and forwarded only when that sibling exists in the mounted tree, dropped otherwise",
    rewrite: (value, plan) => containerBinaryPath(value, plan.containerPlatform),
  },
  {
    key: "NODE_V8_COVERAGE",
    because: "the whole-tree gate's capture runs the suite with a workdir-relative dump path; the container workdir is the mounted tree, so the dumps land in it for the host-side converter",
  },
];

const DROPPED_KEYS_NAMED = 12;

function safeDirectoryFlags(plan) {
  const dirs = [...new Set([plan.root, plan.scriptsRoot, plan.extraMount, CONTAINER_ALIAS].filter(Boolean))];
  const flags = ["-e", `GIT_CONFIG_COUNT=${dirs.length}`];
  dirs.forEach((dir, i) => {
    flags.push("-e", `GIT_CONFIG_KEY_${i}=safe.directory`, "-e", `GIT_CONFIG_VALUE_${i}=${dir}`);
  });
  return flags;
}

export function containerBinaryPath(hostPath, platform, hostPlatform = `${process.platform}-${process.arch}`, exists = existsSync) {
  if (!hostPath || !platform) return null;
  const parts = String(hostPath).split("/");
  const index = parts.lastIndexOf(hostPlatform);
  if (index === -1) return null;
  const candidate = [...parts.slice(0, index), platform, ...parts.slice(index + 1)].join("/");
  return exists(candidate) ? candidate : null;
}

function forwardEntry(entry, env, plan) {
  const value = env?.[entry.key];
  if (value == null || !secretSafeKey(entry.key)) return null;
  return entry.rewrite ? entry.rewrite(value, plan) : value;
}

function uncarriedKeys(env, carried) {
  return Object.keys(env ?? {})
    .filter((key) => env[key] != null && !carried.has(key))
    .sort();
}

function containerEnv(plan, env) {
  const flags = [];
  for (const [key, value] of CONTAINER_PINS) flags.push("-e", `${key}=${value}`);
  flags.push(...safeDirectoryFlags(plan), "-e", `${MARKER_ENV}=docker`, "-e", "CI=true");
  const carried = new Set(PINNED_KEYS);
  for (const entry of FORWARDED_ENV) {
    const forwarded = forwardEntry(entry, env, plan);
    if (forwarded == null) continue;
    flags.push("-e", `${entry.key}=${forwarded}`);
    carried.add(entry.key);
  }
  return { flags, dropped: uncarriedKeys(env, carried) };
}

export function droppedKeysLine(plan, env = process.env) {
  if (plan.mode !== "docker") return null;
  const dropped = containerEnv(plan, env).dropped;
  if (dropped.length === 0) return null;
  const named = dropped.slice(0, DROPPED_KEYS_NAMED);
  const more = dropped.length - named.length;
  return `egress-deny: dropped ${dropped.length} host-only keys: ${named.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
}

function mountFlags(plan) {
  const flags = ["-v", `${plan.root}:${plan.root}`];
  if (plan.scriptsRoot && plan.scriptsRoot !== plan.root) flags.push("-v", `${plan.scriptsRoot}:${plan.scriptsRoot}`);
  if (plan.extraMount) flags.push("-v", `${plan.extraMount}:${plan.extraMount}`);
  if (plan.aliasMount) flags.push("-v", `${plan.root}:${CONTAINER_ALIAS}`);
  for (const shadow of plan.shadows ?? []) {
    flags.push("--tmpfs", `${join(CONTAINER_ALIAS, shadow)}:${DOCKER_TMPFS_OPTS}`);
  }
  return flags;
}

function mapArgv(argv) {
  return argv.map((a, i) => (i === 0 && a === process.execPath ? "node" : a));
}

function dockerArgv(plan, argv, env, name = plan.containerName) {
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const gid = typeof process.getgid === "function" ? process.getgid() : 0;
  return [
    "docker",
    "run",
    "--rm",
    "--network",
    "none",
    "--user",
    `${uid}:${gid}`,
    "--name",
    name,
    ...containerEnv(plan, env).flags,
    ...mountFlags(plan),
    "-w",
    plan.workdir,
    "--entrypoint",
    "/usr/bin/env",
    plan.image,
    ...mapArgv(argv),
  ];
}

export function wrapArgv(argv, plan, env = process.env) {
  if (plan.mode === "unshare") {
    return ["unshare", "-n", "sh", "-c", `ip link set lo up 2>/dev/null || true; exec "$@"`, "sh", ...argv];
  }
  if (plan.mode === "docker") {
    return dockerArgv(plan, argv, env);
  }
  return [...argv];
}

export function wrapCommandString(command, plan, env = process.env) {
  if (plan.mode === "unshare") {
    return `unshare -n sh -c ${q(`ip link set lo up 2>/dev/null || true; exec "$@"`)} sh ${q(command)}`;
  }
  if (plan.mode === "docker") {
    return dockerArgv(plan, ["bash", "-c", command], env, freshContainerName()).map(q).join(" ");
  }
  return command;
}

export const CANARY_STEP = "canary";
const CANARY_BOUND_MS = 60000;
const CANARY_CLEANUP_MS = 5000;

const CANARY_SCRIPT = `set -u
fail() { printf '%s\\n' "$1" | tr '\\n' ' ' >&2; exit 3; }
bounded() {
  secs="$1"; shift
  "$@" & p=$!
  ( sleep "$secs" 2>/dev/null; kill "$p" 2>/dev/null ) 2>/dev/null 1>/dev/null & w=$!
  wait "$p"; rc=$?
  kill "$w" 2>/dev/null; wait "$w" 2>/dev/null
  if [ "$rc" -ge 128 ]; then rc=124; fi
  return "$rc"
}
tmp_root="\${TMPDIR:-/tmp}"
tmpd="$(bounded 5 mktemp -d "$tmp_root/afk-canary.XXXXXX")" || fail "tmp: mktemp -d under TMPDIR=$tmp_root failed (rc=$?) - the container temp root cannot hold a suite's fixtures"
rmdir "$tmpd" 2>/dev/null || true
loc_err="$(bounded 5 locale 2>&1 1>/dev/null)"
if [ -n "$loc_err" ]; then fail "locale: LC_ALL=\${LC_ALL:-C.UTF-8} does not resolve in the container: $loc_err"; fi
git_out="$(bounded 5 git rev-parse HEAD 2>&1)" || fail "git: rev-parse failed on the mounted tree: $git_out"
runner="\${1:-node}"
command -v "$runner" >/dev/null 2>&1 || fail "runner: $runner is not on the container's PATH"
bounded 10 "$runner" --version >/dev/null 2>&1 || fail "runner: $runner does not execute in the container (rc=$?)"
`;

export function canaryArgv(plan, env = process.env, runner = "node") {
  if (plan.mode !== "docker") return null;
  return dockerArgv(plan, ["bash", "-c", CANARY_SCRIPT, "canary", runner], env, `${plan.containerName}-canary`);
}

export function canaryRefusalLine(said) {
  const diag = String(said ?? "").replace(/[\r\n\t]+/g, " ").trim();
  return `FAIL ${CANARY_STEP} — the step cannot run here: install a container environment that can run the suites (rebuild the image: bin/afk.sh) — ${diag || "the container produced no diagnostic"}`;
}

function canarySaid(r) {
  return String(r.stderr ?? r.stdout ?? "").trim();
}

function canaryTimeoutLine(r) {
  if (r.error?.code === "ETIMEDOUT" || r.signal === "SIGTERM") {
    return `canary: killed at the ${CANARY_BOUND_MS / 1000}s bound before any probe reported`;
  }
  return `canary: exited ${r.status ?? r.error?.code ?? "unknown"} without a diagnostic`;
}

export function runCanary(plan, env = process.env, runner = "node", deps = { spawnSync }) {
  const argv = canaryArgv(plan, env, runner);
  if (!argv) return null;
  const r = deps.spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: CANARY_BOUND_MS, env });
  if (r.status === 0 && !r.error) return null;
  return canarySaid(r) || canaryTimeoutLine(r);
}

function canaryCleanup(plan, deps) {
  boundedSpawnSync(deps, ["docker", "rm", "-f", `${plan.containerName}-canary`], { timeoutMs: CANARY_CLEANUP_MS });
}

export function planJson(plan) {
  return JSON.stringify({ ...plan, probe: { ...plan.probe } });
}

function parsePlanJson(text) {
  try {
    const plan = JSON.parse(text);
    if (plan && typeof plan.mode === "string") return plan;
    return null;
  } catch {
    return null;
  }
}

function execCanaryStop(plan, argv, deps) {
  if (plan.mode !== "docker") return;
  const runner = argv[0] === process.execPath ? "node" : argv[0];
  const said = runCanary(plan, process.env, runner, deps);
  if (!said) return;
  process.stderr.write(`== ${CANARY_STEP}\n   ${canaryRefusalLine(said)}\n`);
  canaryCleanup(plan, deps);
  process.exit(3);
}

function execPlanArgv(argv) {
  let plan;
  if (argv[0] === "--plan") {
    plan = parsePlanJson(argv[1]);
    if (!plan || (plan.mode !== "unshare" && plan.mode !== "docker")) {
      process.stderr.write(`egress-deny: exec --plan requires a wrapping plan (unshare or docker), got ${argv[1] ?? "nothing"}\n`);
      process.exit(2);
    }
    argv = argv.slice(2);
  } else {
    plan = denyPlan();
  }
  if (argv[0] !== "--" || argv.length < 2) {
    process.stderr.write(`egress-deny: usage: egress-deny.mjs exec [--plan <json>] -- <command> [args...]\n`);
    process.exit(2);
  }
  return { plan, argv: argv.slice(1) };
}

function execRelay(child) {
  const relay = (signal) => {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {}
    }
  };
  process.on("SIGTERM", () => relay("SIGTERM"));
  process.on("SIGINT", () => relay("SIGINT"));
}

function execChildExit(deps, plan, usesDocker) {
  return (code, signal) => {
    if (usesDocker) {
      boundedSpawnSync(deps, ["docker", "rm", "-f", plan.containerName], { timeoutMs: 5000 });
    }
    process.exit(signal ? 1 : (code ?? 1));
  };
}

function execChildError(e) {
  process.stderr.write(`egress-deny: cannot spawn the denied command: ${e.message}\n`);
  process.exit(1);
}

function execMain(argv) {
  const deps = { spawnSync };
  const parsed = execPlanArgv(argv);
  const plan = parsed.plan;
  argv = parsed.argv;
  if (plan.mode === "docker") plan.containerName = freshContainerName();
  const usesDocker = plan.mode === "docker";
  if (usesDocker) reaperOk(deps);
  process.stderr.write(`${bannerLine(plan)}\n`);
  const dropped = droppedKeysLine(plan);
  if (dropped) process.stderr.write(`${dropped}\n`);
  execCanaryStop(plan, argv, deps);
  const wrapped = wrapArgv(argv, plan, process.env);
  const child = spawn(wrapped[0], wrapped.slice(1), { stdio: "inherit", detached: true });
  execRelay(child);
  child.on("exit", execChildExit(deps, plan, usesDocker));
  child.on("error", execChildError);
}

function planMain(json) {
  const plan = denyPlan();
  process.stdout.write(`${json ? planJson(plan) : bannerLine(plan)}\n`);
  if (json) {
    process.stderr.write(`${bannerLine(plan)}\n`);
  }
}

const argv = process.argv.slice(2);
const command = argv[0];
const invokedDirectly = process.argv[1] && (() => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  if (command === "plan") {
    planMain(argv.includes("--json"));
  } else if (command === "exec") {
    execMain(argv.slice(1));
  } else {
    process.stderr.write(`egress-deny: usage: egress-deny.mjs plan [--json] | exec [--plan <json>] -- <command> [args...]\n`);
    process.exit(2);
  }
}
