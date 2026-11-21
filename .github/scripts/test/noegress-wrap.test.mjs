/**
 * Seam: .github/scripts/test/noegress-wrap.test.mjs — the deny's wrapping surface: the rung line states
 * which rung a run built (#621), the domains runner announces it once per process, the
 * unshare wrap's composition and the marker/opt-out no-ops, servedShadows read from the
 * worktree's manifest, and the CLI's exec passthrough, usage refusals and plan --json.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { wrapArgv, wrapCommandString, unavailableLine, rungLine, denyChildEnv, servedShadows } from "../../../.github/scripts/egress-deny.mjs";

test("#621: the rung line states which rung a run built — the marker's line says it builds none", () => {
  const marker = rungLine({ mode: "marker", mechanism: "docker", probe: {} });
  assert.match(marker, /^egress deny: marker — /, "the mode leads, in the greppable egress vocabulary");
  assert.match(marker, /mechanism: docker/, "the inherited mechanism is named");
  assert.match(marker, /this run builds no rung/, "the plain clause states no rung was built");
  assert.match(marker, /a green here exercises the outer wrap, not the docker rung/, "the clause says what a green here did exercise");

  const docker = rungLine({
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/run-tree",
    probe: {},
  });
  assert.match(docker, /^egress deny: docker rung — /, "the rung actually selected is named");
  assert.match(docker, /image sandcastle:run-pi-in-colima-afk/, "the rung's image is named");
  assert.match(docker, /rooted at \/Users\/host\/run-tree/, "the tree the plan rooted at is named");

  const unshare = rungLine({ mode: "unshare", mechanism: "unshare", probe: {} });
  assert.match(unshare, /^egress deny: unshare rung — /);
  assert.match(unshare, /plan\.root is unused/, "no container tree — the root is said to be unused, never printed");
  assert.doesNotMatch(unshare, /rooted at /);

  const optout = rungLine({ mode: "optout", mechanism: null, probe: {} });
  assert.match(optout, /^egress deny: optout — /);
  assert.match(optout, /RPI_TEST_EGRESS=1/, "the env key is named");

  const none = { mode: "none", mechanism: null, probe: { unshare: "exited 1", docker: "ENOENT" } };
  assert.equal(rungLine(none), unavailableLine(none), "the refusal keeps its line — every failed probe named");
});

test("#621: the domains runner announces the built rung once per process — every mode, never only the refused case", () => {
  const src = readFileSync(".github/scripts/domainslib/child.mjs", "utf8");
  const start = src.indexOf("function suiteDenyPlan");
  const end = src.indexOf("export function childEnv");
  assert.ok(start !== -1 && end > start, "suiteDenyPlan is where the pin looks");
  const body = src.slice(start, end);
  assert.ok(body.indexOf("rungLine(denyMemo)") !== -1, "the announce prints the seam's rung line");
  assert.equal(body.indexOf('denyMemo.mode === "none"'), -1, "the announce is not gated on the refused case — a marker run must state it builds no rung");
  assert.match(body, /if \(!denyAnnounced\)/, "the once memo survives — one line per process, never one per domain");
  const importLine = src.match(/import \{[^}]*\} from "\.\.\/egress-deny\.mjs";/);
  assert.ok(importLine && importLine[0].includes("rungLine"), "the rung line is composed by the egress-deny seam, never re-implemented in the runner");
});

test("#568: the unshare wrap brings loopback up and execs the original argv; the composition quotes the command", () => {
  const plan = { mode: "unshare", mechanism: "unshare", probe: {} };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {});
  assert.deepEqual(argv.slice(0, 6), ["unshare", "-n", "sh", "-c", 'ip link set lo up 2>/dev/null || true; exec "$@"', "sh"]);
  assert.deepEqual(argv.slice(6), ["node", "--test", "a.test.mjs"]);
  assert.equal(wrapCommandString("node --test a.test.mjs", plan, {}), `unshare -n sh -c 'ip link set lo up 2>/dev/null || true; exec "$@"' sh 'node --test a.test.mjs'`);
});

test("#934: two docker wrapArgv calls from one plan mint distinct reaper-shaped names; an explicit name is honoured", () => {
  const plan = { mode: "docker", root: "/r", workdir: "/r", image: "img", containerName: "sandcastle-egress-1-0001", probe: {} };
  const nameOf = (argv) => argv[argv.indexOf("--name") + 1];
  const a = nameOf(wrapArgv(["node", "-e", "1"], plan, {}));
  const b = nameOf(wrapArgv(["node", "-e", "1"], plan, {}));
  assert.notEqual(a, b);
  for (const n of [a, b]) assert.match(n, /^sandcastle-egress-\d+-[0-9a-f]+$/);
  assert.equal(nameOf(wrapArgv(["node", "-e", "1"], plan, {}, plan.containerName)), plan.containerName);
});

test("#568: marker and opt-out modes wrap nothing; the child env carries the marker only under an active deny", () => {
  const bare = { mode: "optout", mechanism: null, probe: {} };
  assert.deepEqual(wrapArgv(["node", "-e", "1"], bare, {}), ["node", "-e", "1"]);
  assert.equal(wrapCommandString("node -e 1", bare, {}), "node -e 1");
  assert.deepEqual(denyChildEnv(bare, { A: "1" }), { A: "1" });
  assert.deepEqual(denyChildEnv({ mode: "unshare", mechanism: "unshare", probe: {} }, { A: "1" }), { A: "1", RPI_EGRESS_DENIED_NS: "unshare" });
  assert.deepEqual(denyChildEnv({ mode: "marker", mechanism: "docker", probe: {} }, { A: "1", RPI_EGRESS_DENIED_NS: "docker" }), {
    A: "1",
    RPI_EGRESS_DENIED_NS: "docker",
  });
});

test("#568: servedShadows collects requires paths that carry a servedBy, from the worktree's own manifest", () => {
  const read = (p) =>
    JSON.stringify({
      domains: [
        { name: "fe", requires: [{ path: "vito/front-end/node_modules", hint: "npm ci", servedBy: "/home/agent/node_modules/.sha" }] },
        { name: "be", requires: [{ path: "vito/back-end/node_modules", hint: "npm ci" }] },
        { name: "dup", requires: [{ path: "vito/front-end/node_modules", hint: "npm ci", servedBy: "/x" }] },
      ],
    });
  assert.deepEqual(servedShadows("/tmp/whatever", read), ["vito/front-end/node_modules"]);
  assert.deepEqual(servedShadows("/tmp/whatever", () => "{broken"), [], "a malformed manifest shadows nothing");
});

test("#568: the CLI exec passthrough announces the deny state and never blocks a none-mode host", () => {
  const r = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec", "--", process.execPath, "-e", "process.stdout.write('PASSTHROUGH\\n')"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(r.status, 0, `exec exited ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /PASSTHROUGH/);
  assert.match(r.stderr, /egress deny: /, "the banner names the deny state on stderr");
});

test("#568: the CLI refuses usage errors and exec --plan only accepts a wrapping plan", () => {
  const noArgs = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec"], { encoding: "utf8", timeout: 30000 });
  assert.equal(noArgs.status, 2);
  const badPlan = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "exec", "--plan", '{"mode":"none"}', "--", "true"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(badPlan.status, 2);
  assert.match(badPlan.stderr, /requires a wrapping plan/);
});

test("#568: the CLI plan --json emits a machine-readable plan alongside the banner", () => {
  const r = spawnSync(process.execPath, [".github/scripts/egress-deny.mjs", "plan", "--json"], { encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout.trim());
  assert.ok(["marker", "optout", "unshare", "docker", "none"].includes(plan.mode), `unexpected live mode ${plan.mode}`);
  assert.match(r.stderr, /egress deny: /);
});

