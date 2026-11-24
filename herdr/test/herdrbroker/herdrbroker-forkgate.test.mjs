import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import net from "node:net";
import { hello } from "./herdrbroker-fixture.mjs";
const FORK = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");

const FORK_GATE_ROWS = [
  { where: "fork", probe: /HERDR_INTEGRATION_VERSION=9/, why: "the official base version is pinned as the drift marker" },
  { where: "fork", probe: /REPO-OWNED FORK[\s\S]*review gate/, why: "the review-gate header (the diff inventory) must exist" },
  { where: "fork", probe: "ENDPOINT SUBSTITUTION", why: "review-gate header documents the ENDPOINT SUBSTITUTION diff item" },
  { where: "fork", probe: "HELLO AUTH", why: "review-gate header documents the HELLO AUTH diff item" },
  { where: "fork", probe: "SESSION-REF STRIP", why: "review-gate header documents the SESSION-REF STRIP diff item" },
  { where: "fork", probe: "CHANNEL MARKER", why: "review-gate header documents the CHANNEL MARKER diff item" },
  { where: "fork", probe: "DELIVERED MEANS BROKER-ACCEPTED", why: "review-gate header documents the DELIVERED MEANS BROKER-ACCEPTED diff item" },
  { where: "fork", probe: /HERDR_BROKER_ADDR/, why: "diff item 1: gateway address env" },
  { where: "fork", probe: /lastIndexOf\(":"\)/, why: "diff item 1: explicit host:port parse (bare string = unix path)" },
  { where: "fork", probe: /broker\.hello/, why: "diff item 2: hello auth frame" },
  { where: "fork", probe: /HERDR_BROKER_TOKEN/, why: "diff item 2: per-run token" },
  { where: "fork", probe: /writeMarker\("dead"\)/, why: "diff item 4: dead marker on the second consecutive failed dial" },
  { where: "fork", probe: /writeMarker\("ok"\)/, why: "diff item 4: ok marker on the first successful redial" },
  { where: "fork", probe: /500\)\,?/, why: "two-strike dial preserved (first strike)" },
  { where: "fork", probe: /1500/, why: "two-strike dial preserved (second strike)" },
  { where: "fork", probe: /herdr:blocked/, why: "pi event wiring unchanged (blocked consumption)" },
  { where: "fork", probe: /Date\.now\(\) \* 1000/, why: "fork seq scale unchanged (the broker rewrites at forward time)" },
  { where: "fork", probe: /FORK DEBUG LOG/, why: "review-gate header documents the FORK DEBUG LOG diff item" },
  { where: "fork", probe: /process\.env\.HERDR_FORK_DEBUG/, why: "diff item 5: the debug path comes from the opt-in env var" },
  { where: "body", probe: /if \(!debugPath\) return;/, why: "diff item 5: unset HERDR_FORK_DEBUG means debug() never writes — off by default" },
  { where: "body", probe: /token=\$\{brokerToken \? "set" : "UNSET"\}/, why: "the DISABLED line may only reveal token presence (set/UNSET), never its value" },
  { where: "body", probe: /dial\.note = `rejected \(\$\{[^}]*\}\)`/, why: "diff item 6: an error frame fails the dial with the broker's code in the debug line" },
  { where: "body", probe: /"error" in frame/, why: "diff item 6: frames are classified by their error member, not by byte arrival" },
  { where: "body", probe: /setImmediate\(\(\) => settle\(true\)\)/, why: "diff item 6: delivered resolution is deferred so a racing error frame wins (and the paused tier still resolves on the hello ack, §5.4)" },
];

const FORK_GATE_ABSENT_ROWS = [
  { where: "body", probe: /debug\([^)]*\$\{brokerToken\}/, why: "the channel token's VALUE is never logged" },
  { where: "body", probe: "agent_session", why: "fork side of the double strip: no agent_session_* on any frame" },
  { where: "body", probe: "resume_argv", why: "fork side of the double strip: no resume_argv" },
  { where: "body", probe: "report_agent_session", why: "fork side of the double strip: no pane.report_agent_session" },
  { where: "body", probe: "HERDR_SOCKET_PATH", why: "endpoint substitution: the unix-socket endpoint is gone" },
];

test("fork review gate (§8 criterion 4): the diff vs the official extension stays transport-only", () => {
  const fork = readFileSync(FORK, "utf8");
  const body = fork
    .slice(fork.indexOf('\nimport net'))
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const scope = (where) => (where === "body" ? body : fork);
  const probed = (text, probe) => (typeof probe === "string" ? text.includes(probe) : probe.test(text));
  for (const { where, probe, why } of FORK_GATE_ROWS) {
    assert.ok(probed(scope(where), probe), why);
  }
  for (const { where, probe, why } of FORK_GATE_ABSENT_ROWS) {
    assert.ok(!probed(scope(where), probe), why);
  }
});

test("the fork is never host-synced — the installer cannot clobber the transport diff", () => {
  const installer = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "init-repo.sh"), "utf8");
  const loose = installer.slice(installer.indexOf("LOOSE_EXTENSIONS=("), installer.indexOf("\n)", installer.indexOf("LOOSE_EXTENSIONS=(")));
  assert.match(installer.slice(installer.indexOf("\n)", installer.indexOf("LOOSE_EXTENSIONS=(")) + 1), /^\)\n/, "sanity: the slice ends at the array's own closing paren (the \\n) boundary), not a paren inside the comment block — a first-')' slice would land mid-comment and inspect nothing");
  assert.ok(!/"herdr-agent-state\.ts"/.test(loose.replace(/#.*$/gm, "")), "the fork must not be listed in LOOSE_EXTENSIONS (host sync would overwrite it)");

  const slice = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "interactiveslicelib", "provision.sh"), "utf8");
  assert.match(slice, /cp -f "\$FORK_SRC" "\$FORK_REL"/, "an absent fork is provisioned from the installer's own checkout (#184)");
  assert.match(slice, /no fork to provision/, "a fork-less installer checkout refuses to provision (#184)");
  assert.match(slice, /! grep -q "REPO-OWNED FORK"/, "the installer asserts the fork's review-gate header survived");
  assert.match(slice, /checkout -- \$FORK_REL/, "and names the restore command");
});
