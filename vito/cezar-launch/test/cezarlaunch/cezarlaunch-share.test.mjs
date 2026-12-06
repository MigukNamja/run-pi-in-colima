import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyShared } from "../../src/cezarlaunch/cezarlaunch-share.mjs";

const REPOS = { dir: "/Users/m/.cezar/repos", loss: "clones under /repos" };
const SCRATCH = { dir: "/Users/m/.cezar/scratch", loss: "handoffs under /scratch" };

const rig = (fail) => {
  const calls = [];
  const written = [];
  const removed = [];
  return {
    calls,
    written,
    removed,
    fs: { writeFileSync: (p) => written.push(p), rmSync: (p) => removed.push(p) },
    docker: (args) => {
      calls.push(args);
      if (fail) throw new Error("Error response from daemon: failed to create shim");
      return "";
    },
  };
};

test("one run proves every shared folder: one read-only bind, one sentinel each, and the sentinels come back out", () => {
  const r = rig(false);
  verifyShared({ docker: r.docker, tag: "t", probes: [REPOS, SCRATCH], fs: r.fs });
  assert.equal(r.calls.length, 1, "every folder is proved in the one image load, so a missing second one surfaces now");
  const [run] = r.calls;
  assert.equal(run[run.indexOf("--entrypoint") + 1], "sh");
  assert.ok(run.includes("--rm"), "the probe container takes no state with it");
  assert.deepEqual(run.filter((a, i) => run[i - 1] === "-v"), ["/Users/m/.cezar/repos:/probe0:ro", "/Users/m/.cezar/scratch:/probe1:ro"]);
  assert.deepEqual(r.written.map((p) => p.split("/").slice(0, -1).join("/")), [REPOS.dir, SCRATCH.dir]);
  assert.ok(run.at(-1).includes(`test -f /probe0/${r.written[0].split("/").pop()}`));
  assert.ok(run.at(-1).includes(`test -f /probe1/${r.written[1].split("/").pop()}`));
  assert.deepEqual(r.removed, r.written);
});

test("a folder the probe cannot see refuses the launch, naming the folder, what is lost with the VM and the colima fix", () => {
  const r = rig(true);
  assert.throws(
    () => verifyShared({ docker: r.docker, tag: "t", probes: [REPOS, SCRATCH], fs: r.fs }),
    /\/Users\/m\/\.cezar\/repos .*clones under \/repos.*\/Users\/m\/\.cezar\/scratch .*handoffs under \/scratch.*writable: true.*colima restart/s,
  );
  assert.deepEqual(r.removed, r.written, "the sentinel is removed even when the probe fails");
});