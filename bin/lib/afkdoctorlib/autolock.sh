AUTOLOCK_STATE_DIR=""
AUTOLOCK_LINE=""
AUTOLOCK_RC=0

afkdoctor_autolock_eval_js() {
  cat <<'JS'
const fs = require("fs"), path = require("path");
const dir = process.argv[1];
const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
const unknown = (why) => { console.log(`UNKNOWN: ${why}`); process.exit(0); };
let autos, lines;
try { autos = JSON.parse(read("automations.json")).automations || []; } catch (e) { unknown("automations.json unreadable in " + dir); }
try { lines = read("automation-log.ndjson").split("\n"); } catch (e) { unknown("automation-log.ndjson unreadable in " + dir); }
const entries = [];
for (const l of lines) { try { const e = JSON.parse(l); if (e && e.ts) entries.push(e); } catch (e) {} }
const t = (s) => Date.parse(s);
const lockInfo = (f) => {
  let raw;
  try { raw = read(f); } catch (e) { return null; }
  let j = {};
  try { j = JSON.parse(raw) || {}; } catch (e) {}
  const started = j.startedAt && !isNaN(t(j.startedAt)) ? j.startedAt : null;
  const pid = Number.isInteger(j.pid) ? j.pid : null;
  return { file: f, pid, started };
};
const isSkip = (e) => e.result === "skipped" || /lease is held/.test(e.reason || "");
for (const a of autos) {
  if (!a.enabled || !(a.intervalSeconds > 0)) continue;
  const mine = entries.filter((e) => e.automationId === a.id);
  const real = mine.filter((e) => !isSkip(e)).map((e) => t(e.ts)).filter((n) => !isNaN(n));
  const lastReal = real.length ? Math.max(...real) : null;
  if (lastReal !== null && Date.now() - lastReal <= 3 * a.intervalSeconds * 1000) continue;
  const skips = mine.filter((e) => isSkip(e) && (lastReal === null || t(e.ts) > lastReal));
  if (!skips.length) continue;
  const mut = skips.some((e) => /mutation/.test(e.reason || ""));
  const order = mut ? ["automation-mutation.lock", "automation-poll.lock"] : ["automation-poll.lock", "automation-mutation.lock"];
  const lock = order.map(lockInfo).find(Boolean) || { file: order[0] + " (absent)", pid: null, started: null };
  const age = lock.started ? ` (age ${Math.round((Date.now() - t(lock.started)) / 1000)}s)` : "";
  const last = lastReal === null ? "none logged" : new Date(lastReal).toISOString();
  console.log(`WEDGED: ${a.name} — lock ${lock.file} pid ${lock.pid ?? "unknown"} started ${lock.started ?? "unknown"}${age}, last real poll ${last}; remedy: confirm no other cockpit uses ${dir}, then remove the stale lock file and let the next poll take the lease.`);
  process.exit(1);
}
console.log("OK");
JS
}

afkdoctor_autolock_run() {
  AUTOLOCK_RC=0
  if [[ ! -d "$AUTOLOCK_STATE_DIR" || ! -r "$AUTOLOCK_STATE_DIR" ]]; then
    AUTOLOCK_LINE="UNKNOWN: state dir $AUTOLOCK_STATE_DIR absent or unreadable"
    return 0
  fi
  AUTOLOCK_LINE="$(node -e "$(afkdoctor_autolock_eval_js)" "$AUTOLOCK_STATE_DIR" 2>/dev/null)" || AUTOLOCK_RC=$?
  [[ -n "$AUTOLOCK_LINE" ]] || { AUTOLOCK_LINE="UNKNOWN: evaluation failed"; AUTOLOCK_RC=0; }
  [[ "$AUTOLOCK_RC" -le 1 ]] || { AUTOLOCK_LINE="UNKNOWN: evaluation failed"; AUTOLOCK_RC=0; }
}

afkdoctor_cmd_autolock() {
  AUTOLOCK_STATE_DIR="$REPO_ROOT/.ai/cezar"
  if [[ "${1:-}" == --state-dir ]]; then
    [[ -n "${2:-}" ]] || afkdoctor_die "--state-dir needs a directory — re-run with --state-dir <dir>."
    AUTOLOCK_STATE_DIR="$2"
  elif [[ $# -gt 0 ]]; then
    afkdoctor_die "check automation-lock takes only --state-dir <dir>."
  fi
  afkdoctor_autolock_run
  printf '%s\n' "$AUTOLOCK_LINE"
  return "$AUTOLOCK_RC"
}

afkdoctor_autolock_fold() {
  AUTOLOCK_STATE_DIR="$REPO_ROOT/.ai/cezar"
  afkdoctor_autolock_run
  [[ "$AUTOLOCK_RC" -eq 0 ]] || printf '%s\n' "$AUTOLOCK_LINE"
  return "$AUTOLOCK_RC"
}
