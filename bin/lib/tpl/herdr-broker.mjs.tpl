// herdr-broker.mjs — the narrow broker of the secure two-way Herdr channel
// (spec docs/specs/secure-herdr-channel.md §2–§3, build ticket #65; restore
// metadata leg §4, build ticket #66). Host-side, imported by the generated
// tui.mts; runs in-process, sharing the TUI wrapper's teardown — no child
// process, no daemon (spec §3.1).
//
// The repo-owned forked extension inside the sandbox (endpoint-substitution-
// only diff; see the fork's header review gate) dials 127.0.0.1:<ephemeral>
// through colima's user-v2 gateway NAT, and this broker authenticates,
// allowlists, force-rewrites and forwards every frame upstream to herdr.sock.
// The container never holds a herdr.sock path or any herdr credential (spec
// §6); the only container env this adds is the run-scoped channel triple
// (HERDR_BROKER_ADDR / HERDR_BROKER_TOKEN / HERDR_CHANNEL_MARKER) — ADR-0002
// posture, rotation is structural (every TUI start re-keys, spec §3.3).
//
// Fail-closed (spec §3.2): no upstream socket path, no pane id, or a failed
// bind → startHerdrBroker resolves undefined and the broker never starts;
// the caller runs the scrape tier from t0. The bind is ALWAYS 127.0.0.1 on an
// ephemeral port (the gateway-addr bind premise was live-disproven in the
// prototype — EADDRNOTAVAIL — and 127.0.0.1 is strictly narrower). The
// container dials `dialHost` (192.168.5.2 under colima: Lima's gvproxy NATs
// the user-v2 gateway to host loopback), never a wider address. No 0.0.0.0,
// no LAN bind, ever.
//
// Authorization (spec §3.5): allowlist = pane.report_agent + pane.release_agent
// only; pane_id / source / agent are force-rewritten regardless of frame
// contents; `state` is validated against the enum (required on report frames);
// `seq` is rewritten AT FORWARD TIME on a per-source monotonic Date.now()
// stream — the fork's Date.now()*1000 seqs would otherwise permanently
// dominate the shared custom:pi-colima seq gate (a small-seq report after a
// high-seq one goes silently dead, ground-truth rule 3); agent_session_* /
// resume_argv are stripped (broker side of the double strip — the fork-side
// strip lives in the repo-owned fork; session/resume metadata is sole broker
// ownership, spec §4.3/ticket #66); a per-connection frame cap and a
// concurrent-connection cap ride along as hardening.
//
// Restore metadata (spec §4, build ticket #66): sole broker ownership (§4.3) —
// the fork is a dumb state-only relay, so the broker itself builds and reports
// `resume_argv` + `agent_session_path` upstream as pane.report_agent_session
// on the same per-source seq stream (single writer per tier, §5.1). Reporting
// waits until an accepted state report means the source HOLDS the pane (herdr
// answers resume_not_accepted otherwise), then refreshes whenever the newest
// session file changes. Dual-path mapping (§4.4): agent_session_path carries
// the HOST-side path (herdr's staleness checks run on the host); the argv's
// --session carries the fixed in-container path; the one prefix rewrite is
// asserted at broker startup and the resume leg degrades with a log line when
// it doesn't hold.
//
// How herdr runs the argv (build-phase check for the §4.2/§10 retreat, made
// from primary sources — herdr v0.9.3 src/agent_resume.rs +
// src/app/agent_resume.rs): restore TYPES the command into the pane's shell
// as a shell line built by per-element POSIX quoting (`shell_command_from_argv`
// / `shell_quote`; apostrophes are banned because that quoting cannot survive
// PowerShell). The `sh -c` wrapper therefore survives — the script rides as
// ONE single-quoted argv element and is parsed by sh, not the pane shell — so
// NO retreat to a bare `docker exec` argv is needed. The trade stays narrowed:
// the script is apostrophe-free, and every value that lands in it is either
// broker-derived or byte-shape-checked below.
//
// The docker start/exec target is the sandbox container's ID — its hostname
// (docker sets /etc/hostname to the short 12-hex container id), written by the
// TUI's onSandboxReady hook to the bind mount at .sandcastle/sandbox-id —
// sandcastle mints a random container name and exposes nothing else. The file
// is read fresh on every report and must match ^[0-9a-f]{12,64}$ : a container
// can only ever redirect the restore at A docker id, never at arbitrary shell
// text (the session id and TERM/COLORTERM are shape-checked the same way).
//
// Tier control (spec §5, build ticket #67): the degraded-mode ladder owns
// the reporting-tier state machine and this broker carries its writer
// controls — pause()/resume() quiesce/lift the forwarding path (held-latest
// while paused, fresh seq on the resume forward), isListening()/rebind()
// implement the recovery rebind on the fork's baked addr:port (§5.4), and
// the onUpstreamFailure hook is the ladder's engage signal #1 (§5.2). The
// hello handshake stays live while paused: the fork's successful redial is
// what flips the channel marker ok, which is what makes recovery possible.
//
// Audit trail (spec §7, build ticket #68): everything the caller's log
// receives IS the audit trail (source identity is invisible in `agent
// list`). Every upstream forward passes through ONE choke point
// (forwardUpstream), which emits the forward line — method plus the
// post-rewrite state/seq/pane — so "every forward" holds structurally,
// including the restore leg's pane.report_agent_session; every rejection
// (bad token, disallowed method, bad state, unparseable frame, caps) logs;
// the ladder adds every tier transition with its triggering signal. The
// line inventory is documented in README's "Herdr pane reporting" section.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";
import crypto from "node:crypto";

export const HELLO_METHOD = "broker.hello";
export const ALLOWED_METHODS = new Set(["pane.report_agent", "pane.release_agent"]);
export const ALLOWED_STATES = new Set(["idle", "working", "blocked", "unknown"]);
export const STRIPPED_KEYS = ["agent_session_id", "agent_session_path", "resume_argv"];
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;

// ─── Restore argv + session mapping (spec §4, pure — test/herdrrestore.test.mjs) ──

// Fixed by the scaffold: the TUI exports PI_CODING_AGENT_SESSION_DIR in the
// container and bind-mounts this working tree at /home/agent/workspace.
export const CONTAINER_SESSION_DIR = "/home/agent/workspace/.sandcastle/pi-sessions";
// Plain text, NOT markup: this line is TYPED into the user's pane shell on
// restore failure, so no backticks/$/apostrophes (spec §4.2's echo duty).
export const RESUME_HINT = "re-run bin/tui.sh to restore the interactive session";
const TERMINAL_ENV = /^[A-Za-z0-9._+-]+$/; // TERM/COLORTERM values that may ride a -e flag
const CONTAINER_ID = /^[0-9a-f]{12,64}$/; // docker short/full id = the container's hostname
const SESSION_FILE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jsonl$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8192;

// herdr's resume-argv admissibility (v0.9.3 validate_resume_argv), mirrored:
// ≤64 args, ≤8 KiB total, no control characters, no apostrophes, first element
// a plain PATH command name (not a path, not an option). Returns null when
// admissible, else the reason string.
export function resumeArgvRejection(argv, { maxArgs = MAX_RESUME_ARGS, maxBytes = MAX_RESUME_BYTES } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) return "resume_argv must not be empty";
  if (argv.length > maxArgs) return `resume_argv allows at most ${maxArgs} arguments`;
  if (argv.reduce((n, a) => n + String(a).length, 0) > maxBytes) {
    return `resume_argv allows at most ${maxBytes} bytes`;
  }
  if (argv.some((a) => CONTROL_CHARS.test(a))) return "resume_argv must not contain control characters";
  if (argv.some((a) => String(a).includes("'"))) return "resume_argv must not contain apostrophes";
  const first = String(argv[0]);
  if (!/^[A-Za-z0-9_.-]+$/.test(first) || first.startsWith("-")) {
    return "resume_argv must start with a plain command name, not a path";
  }
  return null;
}

// Dual-path mapping precondition (§4.4): the host session dir must be the
// bind-mount twin of the fixed in-container dir — the scaffold layout makes
// both end in the same two segments (.sandcastle/pi-sessions). Asserted at
// broker startup; everything host-side is degraded when this fails.
export function sessionPrefixHolds(hostSessionsDir, containerSessionDir = CONTAINER_SESSION_DIR) {
  const tail = String(containerSessionDir)
    .replace(/\/+$/, "")
    .split("/")
    .slice(-2)
    .join("/");
  return String(hostSessionsDir).replace(/\/+$/, "").endsWith(tail);
}

// Pure dual-path mapping (§4.4): host-side path for agent_session_path,
// in-container path for the argv's --session. The id is a bare basename (pi
// names session files <id>.jsonl); traversal and odd shapes are refused — the
// basename lands in a host-typed shell command, so its byte shape is part of
// the restore leg's narrowed surface.
export function sessionPaths({ hostSessionsDir, sessionId, containerSessionDir = CONTAINER_SESSION_DIR }) {
  const id = String(sessionId);
  if (!SESSION_FILE.test(id) || id.includes("..")) {
    return { ok: false, reason: `unsafe session file name ${JSON.stringify(id)}` };
  }
  if (!sessionPrefixHolds(hostSessionsDir, containerSessionDir)) {
    return { ok: false, reason: `session prefix rewrite does not hold (${hostSessionsDir})` };
  }
  return {
    ok: true,
    hostPath: `${String(hostSessionsDir).replace(/\/+$/, "")}/${id}`,
    containerPath: `${String(containerSessionDir).replace(/\/+$/, "")}/${id}`,
  };
}

// Restore argv builder (§4.2) — ["sh", "-c", <script>], apostrophe-free and
// double-quoted, ≤64 args / ≤8 KiB (checked here via resumeArgvRejection):
// `docker start` the sandbox container (idempotent — survives a
// stopped-but-existing container after a colima/host restart), `docker exec
// -it` with baked TERM/COLORTERM (values not demonstrably safe are dropped so
// the container defaults apply — the builder never widens the script),
// `pi --session` on the IN-CONTAINER session path, and on failure a plain
// echo pointing back to bin/tui.sh before exiting.
export function buildResumeArgv({ containerId, containerPath, term, colorterm }) {
  const id = String(containerId ?? "");
  if (!CONTAINER_ID.test(id)) {
    return { ok: false, reason: `sandbox container id ${JSON.stringify(id)} is not a docker id (12-64 hex)` };
  }
  const path = String(containerPath ?? "");
  if (!path.startsWith("/") || CONTROL_CHARS.test(path) || path.includes("'")) {
    return { ok: false, reason: `container session path ${JSON.stringify(path)} must be absolute, apostrophe-free, control-char-free` };
  }
  const envFlags = [];
  for (const [name, value] of [
    ["TERM", term],
    ["COLORTERM", colorterm],
  ]) {
    if (value !== undefined && value !== null && value !== "" && !CONTROL_CHARS.test(value) && !String(value).includes("'") && TERMINAL_ENV.test(value)) {
      envFlags.push("-e", `${name}=${value}`);
    }
  }
  const env = envFlags.length ? `${envFlags.join(" ")} ` : "";
  const script =
    `docker start ${id} >/dev/null 2>&1; ` +
    `docker exec -it ${env}${id} pi --session ${path} ` +
    `|| echo "${RESUME_HINT}"`;
  const argv = ["sh", "-c", script];
  const rejection = resumeArgvRejection(argv);
  if (rejection) return { ok: false, reason: rejection };
  return { ok: true, argv, bytes: script.length };
}

// 256-bit per-run channel token (spec §3.3) — minted fresh on every TUI
// start, delivered to the container only through the run's env (ADR-0002:
// run-scoped, never persisted, never inherited from the host env).
export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

// Constant-time compare over string inputs. Length-unequal inputs compare
// against themselves first, so the failure of a short token costs the same
// digest work as a failure of a long one.
export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

// Mechanical frame sanitizer (spec §3.5) — the pure heart of the broker:
// strip session/resume metadata, force pane/source/agent, rewrite seq via
// the caller's counter, validate `state` (refused: not in the enum; missing
// on a report frame when requireState is set — release frames carry none).
export function sanitizeReport(raw, { paneId, source, agent, nextSeq, requireState = false }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "params must be an object" };
  }
  const params = { ...raw };
  for (const key of STRIPPED_KEYS) delete params[key];
  params.pane_id = paneId; // the TUI's pane, whatever the frame claimed
  params.source = source; // container frames cannot forge another source
  params.agent = agent;
  params.seq = nextSeq(); // forward-time rewrite, per-source monotonic
  if ("state" in params) {
    if (!ALLOWED_STATES.has(params.state)) {
      return { ok: false, reason: `bad state ${JSON.stringify(params.state)}` };
    }
  } else if (requireState) {
    return { ok: false, reason: "report frame requires state" };
  }
  return { ok: true, params };
}

// Bind + listen (returns a Promise: the fail-closed decision must be known
// BEFORE the container boots, so the caller awaits it and bakes the channel
// env only for a broker that actually came up).
// Resolves { port, addr, token, stop } — addr is what the container dials
// (dialHost:port, baked as HERDR_BROKER_ADDR; the fork parses it explicitly).
export function startHerdrBroker(options) {
  const {
    socketPath, // upstream herdr.sock (host-side); missing → fail closed
    paneId, // the TUI's pane; every frame is rewritten to it
    source = "custom:pi-colima",
    agent = "pi",
    dialHost = "192.168.5.2",
    // Restore metadata (§4): host-side session dir + the bind-mount path of
    // the sandbox-id file the TUI's onSandboxReady hook writes. Both missing
    // → the resume leg stays off (no metadata, no argv — herdr restores a
    // plain shell); provided but shape-broken → degraded with a log line.
    sessionsDir,
    containerIdPath,
    containerSessionDir = CONTAINER_SESSION_DIR,
    term, // baked into the argv only when demonstrably safe (see builder)
    colorterm,
    sessionPollMs = 2000,
    maxConnections = DEFAULT_MAX_CONNECTIONS,
    maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
    onUpstreamFailure, // engage signal #1 (spec §5.2): called with the dial error when a forward fails
    log = () => {},
  } = options || {};

  return new Promise((resolve) => {
    if (!socketPath || !paneId) {
      log(
        "FAIL CLOSED: need HERDR_SOCKET_PATH and a pane id — broker not started; scrape tier runs from t0 (spec §3.2)",
      );
      resolve(undefined);
      return;
    }

    const token = generateToken();
    let lastSeq = 0;
    // Monotonic per-source seq on the Date.now() scale: strictly increasing
    // even for frames forwarded within the same millisecond (ground-truth
    // rule 3 — herdr silently drops equal/small seqs).
    const nextSeq = () => {
      lastSeq = Math.max(lastSeq + 1, Date.now());
      return lastSeq;
    };

    const connections = new Set();

    // ── Tier control (spec §5, ticket #67): the degraded-mode ladder quiesces
    // this writer on engage and lifts it on recovery. Paused, the broker
    // still authenticates hellos (the fork's redial must succeed — it is
    // what flips the channel marker ok, §5.4) but HOLDS the latest allowed
    // frame instead of forwarding it, so the fallback tier stays the single
    // writer (§5.3). The hold is latest-wins: the per-pane agent slot
    // replaces wholesale, so an older held state would only be stale noise.
    // On resume the held frame forwards with a FRESH seq (the rewrite is
    // forward-time even across a hold) and the restore leg re-gates on the
    // next ACCEPTED state report: pause also drops the pane-authority
    // bookkeeping because the ladder's engage release has dropped the resume
    // command upstream (§5.2 "quiesce including release"). That release owns
    // the restore leg's in-flight forward too: the metadata write itself is
    // synchronous with the gate (it can never follow the release), but an ACK
    // resolving after the engage release is not re-latched — the forward
    // re-checks the release generation, because a re-latch would shadow the
    // post-recovery re-report (#183).
    let paused = false;
    let pauseGen = 0; // bumped by every pause() — the engage-release generation, re-checked by the restore leg's in-flight forward (#183)
    let held = null; // { req, params, client } — latest frame held while paused
    function pause() {
      if (paused) return;
      paused = true;
      pauseGen++; // any release invalidates the restore leg's in-flight forward bookkeeping (#183)
      held = null;
      paneHeld = false; // the ladder releases custom:pi-colima — authority must be re-earned
      reportedSession = null; // the resume command was dropped — re-report after recovery
      log("broker tier PAUSED (ladder engage, spec §5.2/§5.3) — container frames held, restore leg gated off");
    }
    function resume() {
      if (!paused) return;
      paused = false;
      log("broker tier RESUMED (ladder recovery, spec §5.3/§5.4) — held frame forwards now; restore leg re-gates on the next accepted state report");
      const h = held;
      held = null;
      if (h) {
        h.params.seq = nextSeq(); // forward-time rewrite survives the hold
        void forwardAllowed(h.req, h.params, h.client);
      }
    }

    // ── Restore leg (§4): observe the host-side session dir, report
    // resume_argv + agent_session_path once the source holds the pane, and
    // refresh when the newest session file changes. Sole broker ownership —
    // the fork never sends session/resume metadata (double strip). All
    // failures here degrade the RESUME LEG only, loudly, never the TUI.
    let resumeEnabled = false; // prefix rewrite asserted at startup (§4.4)
    let sessionTimer = null;
    let paneHeld = false; // an accepted state report made custom:pi-colima the pane's authority
    let observedSession = null; // newest .jsonl basename in the host session dir
    let reportedSession = null; // session the last accepted resume report carried
    let metaInFlight = false;
    const degradedOnce = new Set();
    if (sessionsDir !== undefined && containerIdPath !== undefined) {
      if (sessionPrefixHolds(sessionsDir, containerSessionDir)) {
        resumeEnabled = true;
      } else {
        log(
          `RESUME DEGRADED: session prefix rewrite does not hold (host dir ${sessionsDir} vs container ${containerSessionDir}) — in-container restore disabled (spec §4.4)`,
        );
      }
    } else {
      log("RESUME OFF: no session/container metadata configured — herdr restores a plain shell");
    }
    const degradeOnce = (tag, line) => {
      if (degradedOnce.has(tag)) return;
      degradedOnce.add(tag);
      log(line);
    };
    const readLatestSessionFile = () => {
      try {
        let newest = null;
        let newestMtime = -1;
        for (const f of readdirSync(sessionsDir)) {
          if (!f.endsWith(".jsonl")) continue;
          const m = statSync(join(sessionsDir, f)).mtimeMs;
          if (m > newestMtime) {
            newestMtime = m;
            newest = f;
          }
        }
        return newest;
      } catch {
        return null; // dir not created yet (pi makes it) — the broker never throws
      }
    };
    const readContainerId = () => {
      try {
        const id = readFileSync(containerIdPath, "utf8").trim();
        return /^[0-9a-f]{12,64}$/.test(id) ? id : null;
      } catch {
        return null;
      }
    };
    async function reportSessionMeta(reason) {
      if (!resumeEnabled || !paneHeld || paused || metaInFlight) return;
      const session = observedSession;
      if (!session || session === reportedSession) return;
      const genAtClaim = pauseGen; // a pause() between here and the ack's resolution means the release landed mid-flight (#183)
      metaInFlight = true;
      try {
        const containerId = readContainerId();
        if (!containerId) {
          // Pending, not failed: the hook writes the file at container start,
          // before pi can report — but poll-time races (or a dead container)
          // keep this the safe gate for a host-typed docker target.
          degradeOnce(
            "container-id",
            `RESUME DEGRADED: sandbox id file missing/invalid — session metadata not reported yet (${reason})`,
          );
          return;
        }
        const paths = sessionPaths({ hostSessionsDir: sessionsDir, sessionId: session, containerSessionDir });
        if (!paths.ok) {
          degradeOnce("paths", `RESUME DEGRADED: ${paths.reason} — in-container restore disabled for this session`);
          reportedSession = session; // a session we cannot map will never map; do not retry-loop
          return;
        }
        const resume = buildResumeArgv({ containerId, containerPath: paths.containerPath, term, colorterm });
        if (!resume.ok) {
          degradeOnce("argv", `RESUME DEGRADED: ${resume.reason} — in-container restore disabled for this session`);
          reportedSession = session;
          return;
        }
        const seq = nextSeq();
        const resp = await forwardUpstream({
          id: `broker-session:${seq}`,
          method: "pane.report_agent_session",
          params: {
            pane_id: paneId,
            source,
            agent,
            seq,
            agent_session_path: paths.hostPath, // dual-path mapping: HOST-side ref (§4.4)
            resume_argv: resume.argv, // sh -c wrapper: in-container pi --session inside
          },
        });
        let accepted = false;
        if (resp) {
          try {
            accepted = !JSON.parse(resp)?.error;
          } catch {
            /* an unparseable ack is not an acceptance */
          }
        }
        if (accepted && pauseGen !== genAtClaim) {
          // Mid-flight release (#183, §5.2 quiesce-with-release): the engage
          // landed while this ack was in flight — pause() already dropped the
          // resume command upstream and nulled the latch. Re-latching here
          // would make the post-recovery re-report short-circuit on
          // session === reportedSession, and the reclaimed tier would never
          // re-send its resume metadata. The generation (not the paused flag)
          // is the exact predicate: pause+resume can both complete inside the
          // await window — even with a re-earning state report in between —
          // and the flags would read as if nothing happened. Dropping the
          // latch lets the session poll re-report once authority is re-earned.
          log(
            "RESUME session ack arrived after the engage release — latch dropped, the restore leg re-reports after recovery (§5.2/§5.3)",
          );
        } else if (accepted) {
          reportedSession = session;
          log(`RESUME session reported: session=${session} container=${containerId} seq=${seq} bytes=${resume.bytes} (${reason})`);
        } else {
          log(
            `RESUME session report DEFERRED (upstream ${resp ? "error" : "no response"}) seq=${seq} — retries on the session poll`,
          );
        }
      } finally {
        metaInFlight = false;
      }
    }
    if (resumeEnabled) {
      sessionTimer = setInterval(() => {
        try {
          const newest = readLatestSessionFile();
          if (newest && newest !== observedSession) {
            observedSession = newest;
            log(`RESUME session observed: ${newest} (host ${sessionsDir})`);
          }
          void reportSessionMeta("session-poll");
        } catch {
          /* the restore leg must never break the TUI */
        }
      }, sessionPollMs);
      sessionTimer.unref?.(); // a polling restore leg must never keep the TUI alive on its own
    }

    function rejectWith(client, reqId, code, message) {
      client.write(
        `${JSON.stringify({ id: reqId ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`,
      );
    }

    function handleHello(line, client) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        // #118: every rejection logs before destroy — the audit trail (spec
        // §7) must reconstruct this class too. No error frame: garbage gets
        // no reply, the client is destroyed (fail-closed unchanged), same
        // shape as the unparseable-report path below. The line is never
        // echoed — it is untrusted input and may contain anything.
        log(`REJECTED unparseable hello — closing`);
        client.destroy();
        return false;
      }
      if (req?.method !== HELLO_METHOD || !constantTimeEqual(req?.params?.token, token)) {
        log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "unauthorized");
        // Destroy only after the rejection frame is flushed (#115): an
        // immediate destroy can discard the pending write (RST), and the
        // fork then fails the dial as "closed" without ever seeing WHY.
        client.end();
        return false;
      }
      log(`connection authenticated id=${req.id}`);
      client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
      return true;
    }

    // One fresh upstream connection per forwarded frame (the prototype's
    // proven shape): write the rewritten frame, relay herdr's first response
    // line verbatim — the fork's any-response-resolves semantics get real
    // acks for free (spec §3.4). An upstream error resolves with a
    // synthesized error frame and a logged line (the ladder's engage signal
    // #1 hangs off this — ticket #67).
    //
    // The frame is written the moment the connection object exists, not on
    // the connect event: Node buffers (and flushes, in order) pre-connect
    // writes, and this collapses the seq-claim → frame-write gap to zero.
    // That matters beyond the relay: pane.report_agent_session is seq-gated
    // upstream (v0.9.3 report_is_newer before apply — a dropped-seq frame is
    // still acked Ok), so the resume report is claimed and written in one
    // synchronous block to keep the per-source usage strictly monotonic at
    // herdr's socket. A same-tick reorder between two connections remains
    // theoretically possible and self-heals at the next session report.
    function forwardUpstream(frame) {
      return new Promise((resolveFrame) => {
        // Audit line (spec §7): one per forward — method plus the
        // post-rewrite state/seq/pane — emitted HERE, the single choke
        // point every upstream forward shares (state reports, releases,
        // resumed holds, and the restore leg's pane.report_agent_session).
        log(`-> ${frame.method} state=${frame.params?.state ?? "-"} seq=${frame.params?.seq ?? "-"} pane=${paneId}`);
        let done = false;
        const finish = (line) => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          try {
            up.destroy();
          } catch {
            /* already gone */
          }
          resolveFrame(line);
        };
        const guard = setTimeout(() => finish(""), 5000);
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.write(`${JSON.stringify(frame)}\n`); // buffered pre-connect, flushed in order
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          onUpstreamFailure?.(String(e.code || e.message)); // engage signal #1 (§5.2) — the ladder hangs off this
          finish(
            `${JSON.stringify({ id: frame?.id ?? "?", error: { code: "upstream_failed", message: String(e.code || e.message) } })}\n`,
          );
        });
        let buf = "";
        up.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          finish(buf.slice(0, nl + 1));
        });
        up.on("end", () => finish(""));
      });
    }

    // Sanitized-and-allowed frames land here — immediately, or on resume for
    // a frame that was held while the tier was paused. The seq on a held
    // frame is re-claimed by the caller (resume) so the rewrite stays
    // forward-time (GT rule 3).
    async function forwardAllowed(req, params, client) {
      // The forward's audit line (method/state/seq/pane post-rewrite, §7)
      // is emitted by forwardUpstream — the single choke point every
      // upstream forward shares.
      const resp = await forwardUpstream({ ...req, params });
      if (resp && !client.destroyed) client.write(resp);
      // An accepted state report installs custom:pi-colima as the pane's
      // authority — herdr retrains resume until then (resume_not_accepted,
      // API §1.3) — so the metadata flush starts exactly here (§4.3: argv
      // alongside/after the first state report) and the session poll takes
      // over refreshes. The flush is fire-and-forget; the relay path above
      // must not wait on it.
      if (req.method === "pane.report_agent" && !paneHeld) {
        let accepted = false;
        if (resp) {
          try {
            accepted = !JSON.parse(resp)?.error;
          } catch {
            /* not an ack */
          }
        }
        if (accepted) {
          paneHeld = true;
          void reportSessionMeta("state-report-forwarded");
        } else {
          log(`state report NOT accepted upstream (seq=${params.seq}) — resume reporting stays gated`);
        }
      }
    }

    async function handleRequest(line, client, frames) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log(`REJECTED unparseable frame ${frames} — closing`);
        client.destroy();
        return;
      }
      const method = req?.method;
      if (!ALLOWED_METHODS.has(method)) {
        log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "method_not_allowed");
        return;
      }
      const result = sanitizeReport(req?.params, {
        paneId,
        source,
        agent,
        nextSeq,
        requireState: method === "pane.report_agent",
      });
      if (!result.ok) {
        log(`REJECTED ${method} (invalid: ${result.reason}) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "invalid", result.reason);
        return;
      }
      if (paused) {
        // Quiesced tier (spec §5.3): hold the LATEST allowed frame instead
        // of forwarding — the fallback tier must stay the single writer. The
        // fork needs no reply here: it resolves on the hello ack (the redial
        // success that flips the channel marker ok, §5.4).
        held = { req, params: result.params, client };
        log(`HELD ${method} state=${result.params.state ?? "-"} (broker paused — the fallback tier owns the row, spec §5.3)`);
        return;
      }
      await forwardAllowed(req, result.params, client);
    }

    function onConnection(client) {
      if (connections.size >= maxConnections) {
        log(`REJECTED connection: concurrent-connection cap (${maxConnections})`);
        client.destroy();
        return;
      }
      connections.add(client);
      client.on("close", () => connections.delete(client));
      client.on("error", () => {
        /* the client is fire-and-forget; error events are its problem */
      });
      let buf = "";
      let frames = 0;
      let authed = false;
      client.on("data", (chunk) => {
        buf += chunk.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          if (!authed) {
            // First frame on every connection must be the authenticated
            // hello; anything else is a rogue client (spec §3.3).
            if (!handleHello(line, client)) return;
            authed = true;
            continue;
          }
          frames += 1;
          if (frames > maxFramesPerConnection) {
            log(`REJECTED frame ${frames}: per-connection cap (${maxFramesPerConnection}) — closing`);
            rejectWith(client, "cap", "cap_exceeded");
            client.destroy();
            return;
          }
          void handleRequest(line, client, frames);
        }
      });
    }

    const server = net.createServer(onConnection);
    server.unref(); // a listening broker must never keep the TUI process alive on its own
    let resolved = false;
    let listening = false;
    let boundPort = 0;
    server.on("listening", () => {
      listening = true;
      const addr = server.address();
      if (addr && typeof addr === "object") boundPort = addr.port;
      if (!resolved) {
        resolved = true;
        log(`listening on 127.0.0.1:${boundPort} (pane ${paneId}, upstream ${socketPath})`);
        resolve({
          port: boundPort,
          addr: `${dialHost}:${boundPort}`, // baked as HERDR_BROKER_ADDR; the fork dials this
          token,
          pause,
          resume,
          isListening: () => listening,
          rebind,
          stop,
        });
      } else {
        log(`broker listener REBOUND on 127.0.0.1:${boundPort} — the fork's baked addr:port is restored (spec §5.4)`);
      }
    });
    server.on("error", (e) => {
      if (!resolved) {
        log(
          `FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — broker not started; scrape tier runs from t0 (spec §3.2)`,
        );
        resolve(undefined);
        return;
      }
      // Post-listen failure: mark down and let the ladder rebind the SAME
      // port — the fork bakes the addr:port at load and never re-reads it
      // (§5.4); a fresh ephemeral port would strand the channel forever
      // (prototype v4 failure, v6 fix).
      listening = false;
      log(`broker listener ERROR (${e.code || e.message}) — marked down; the ladder rebinds the same addr:port (spec §5.4)`);
      try {
        server.close();
      } catch {
        /* already down */
      }
    });
    // Recovery rebind (spec §5.4): bring the listener back on the EXACT port
    // the fork dials. No-op while listening; the ladder polls it every tick
    // (while healthy it never fires a re-listen). The ladder is the only
    // caller and its own stop() precedes the TUI teardown's broker.stop() —
    // there is no post-teardown revival path.
    function rebind() {
      if (listening) return Promise.resolve(true);
      return new Promise((res) => {
        const ok = () => {
          cleanup();
          res(true);
        };
        const fail = () => {
          cleanup();
          res(false);
        };
        const cleanup = () => {
          server.removeListener("listening", ok);
          server.removeListener("error", fail);
        };
        server.once("listening", ok);
        server.once("error", fail);
        try {
          server.listen(boundPort, "127.0.0.1");
        } catch {
          cleanup();
          res(false);
        }
      });
    }
    function stop() {
      if (sessionTimer) {
        clearInterval(sessionTimer);
        sessionTimer = null;
      }
      listening = false;
      try {
        server.close();
      } catch {
        /* already closed */
      }
      for (const client of connections) {
        try {
          client.destroy();
        } catch {
          /* already gone */
        }
      }
    }
    server.listen(0, "127.0.0.1");
  });
}
