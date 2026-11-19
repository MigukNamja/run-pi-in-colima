import { spawnSync } from "node:child_process";
import { boundedSpawnSync, CONTAINER_NAME_PREFIX } from "./probe.mjs";
import { dockerArgv } from "./wrap.mjs";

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

export function canaryCleanup(plan, deps) {
  boundedSpawnSync(deps, ["docker", "rm", "-f", `${plan.containerName}-canary`], { timeoutMs: CANARY_CLEANUP_MS });
}
