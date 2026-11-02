import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CAPTURE = resolve(ROOT, "bin", "mux-capture.sh");

const FAKE_CHIEF_SH = `#!/usr/bin/env bash
case "\${1:-}" in
  rpc) exec "$FAKE_CLIENT" ;;
  status) echo "chief status: UP (fake: container running, proxy alive)" ;;
  *) echo "unknown verb $1" >&2; exit 2 ;;
esac
`;

const FAKE_CLIENT = `#!/usr/bin/env bash
log="$FAKE_STATE/events.log"
[ -e "$log" ] || : >"$log"
tail -n +1 -f "$log" &
tailer=$!
trap 'kill "$tailer" 2>/dev/null' EXIT
while IFS= read -r frame; do
  case "$frame" in
    *'"type":"get_last_assistant_text"'*)
      id=$(printf '%s' "$frame" | sed -n 's/.*"id":"\\([^"]*\\)".*/\\1/p')
      printf '%s\\n' "{\\"type\\":\\"response\\",\\"id\\":\\"$id\\",\\"command\\":\\"get_last_assistant_text\\",\\"success\\":true,\\"data\\":{\\"text\\":\\"mux-ok\\"}}" >>"$log"
      ;;
    *'"type":"prompt"'*mux-ok*)
      printf '%s\\n' '{"type":"response","id":"c1","command":"prompt","success":true,"data":{"disposition":"started"}}' >>"$log"
      sleep 0.1
      printf '%s\\n' '{"type":"agent_settled","aborted":false}' >>"$log"
      ;;
    *'"type":"prompt"'*)
      i=1
      while [ "$i" -le "\${FAKE_COUNT_STEPS:-6}" ]; do
        printf '%s\\n' "{\\"type\\":\\"event\\",\\"name\\":\\"message_update\\",\\"data\\":{\\"text\\":\\"count $i\\"}}" >>"$log"
        i=$((i + 1))
        sleep "\${FAKE_COUNT_STEP_DELAY:-0.15}"
      done
      printf '%s\\n' '{"type":"agent_settled","aborted":false}' >>"$log"
      ;;
  esac
done
`;

const SILENT_CLIENT = `#!/usr/bin/env bash
cat >/dev/null
`;

function makeSandbox(t) {
  const root = mkdtempSync(join(tmpdir(), "muxcapture-"));
  const bin = join(root, "bin");
  const state = join(root, "state");
  mkdirSync(bin, { recursive: true });
  mkdirSync(state, { recursive: true });
  cpSync(CAPTURE, join(bin, "mux-capture.sh"));
  writeFileSync(join(bin, "chief.sh"), FAKE_CHIEF_SH);
  writeFileSync(join(root, "fake-client"), FAKE_CLIENT);
  writeFileSync(join(root, "silent-client"), SILENT_CLIENT);
  chmodSync(join(bin, "chief.sh"), 0o755);
  chmodSync(join(root, "fake-client"), 0o755);
  chmodSync(join(root, "silent-client"), 0o755);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, bin, state };
}

function runCapture(root, client, extraEnv = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn("bash", [join(root, "bin", "mux-capture.sh")], {
      env: {
        ...process.env,
        PATH: process.env.PATH,
        FAKE_CLIENT: client,
        FAKE_STATE: join(root, "state"),
        MUX_CAPTURE_SETTLE_TIMEOUT_S: "15",
        MUX_CAPTURE_REPLY_TIMEOUT_S: "10",
        MUX_CAPTURE_GROWTH_TIMEOUT_S: "15",
        MUX_CAPTURE_MIDSTREAM_DELAY_S: "0.4",
        FAKE_COUNT_STEPS: "6",
        FAKE_COUNT_STEP_DELAY: "0.15",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.once("exit", (code) => resolvePromise({ code, out, err }));
  });
}

test("mux-capture: drives the #310 frame sequence and prints both paste-backs (A1.6 #6)", async (t) => {
  const sb = makeSandbox(t);
  const r = await runCapture(sb.root, join(sb.root, "fake-client"));
  assert.equal(r.code, 0, `capture exit 0; stderr: ${r.err}`);
  assert.match(r.out, /paste-back 1: two-client mux/);
  const c2Line = r.out.split("\n").find((l) => l.includes('"id":"c2"'));
  assert.ok(c2Line, `c2 response line present; stdout: ${r.out}`);
  assert.match(c2Line, /mux-ok/);
  assert.match(r.out, /paste-back 2: client-death/);
  assert.match(r.out, /B kept streaming after A's SIGINT: yes/);
  assert.match(r.out, /UP \(fake: container running, proxy alive\)/);
});

test("mux-capture: refuses to attach when the chief is not UP", async (t) => {
  const sb = makeSandbox(t);
  writeFileSync(join(sb.bin, "chief.sh"), `#!/usr/bin/env bash\ncase "\${1:-}" in status) echo "chief status: DOWN (fake)" ;; *) exit 9 ;; esac\n`);
  chmodSync(join(sb.bin, "chief.sh"), 0o755);
  const r = await runCapture(sb.root, join(sb.root, "fake-client"));
  assert.equal(r.code, 1);
  assert.match(r.err, /chief is not UP/);
  assert.doesNotMatch(r.out, /paste-back/);
});

test("mux-capture: settle timeout fails the capture with guidance, no paste-backs", async (t) => {
  const sb = makeSandbox(t);
  const r = await runCapture(sb.root, join(sb.root, "silent-client"), { MUX_CAPTURE_SETTLE_TIMEOUT_S: "2" });
  assert.equal(r.code, 1);
  assert.match(r.err, /capture failed: no agent_settled on B/);
  assert.doesNotMatch(r.out, /paste-back/);
});
