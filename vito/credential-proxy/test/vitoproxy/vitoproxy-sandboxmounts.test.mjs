import { test } from "node:test";
import assert from "node:assert/strict";
import { sandboxMounts } from "../../src/vitoproxy/vitoproxy-sandbox.mjs";
import { VitoProxyError } from "../../src/vitoproxy/vitoproxy-shared.mjs";

const FORBIDDEN = [".cezar", "cezar-fork", ".sandcastle-secrets", "/Users", "Library/Keychains", ".colima"];
const home = "/h/u";
const base = { home, exists: () => false, sandboxCaDir: "/h/u/.vito-run/r1/pub", forbidden: ["/h/u/.vito-run/r1/ca", "/h/u/.vito-run/r1/log"] };

test("the rendered Vito sandbox mounts are the workspace and the public CA, and name no forbidden path", () => {
  const mounts = sandboxMounts({ ...base, workspace: "/h/u/work/proj" });
  assert.equal(mounts.length, 2);
  for (const m of mounts) for (const f of FORBIDDEN.concat(["/ca/ca.key", "/log"])) assert.ok(!m.includes(f), `${m} names ${f}`);
});

test("a workspace that is, contains or sits under a forbidden root is refused", () => {
  for (const workspace of ["/h/u", "/h/u/.cezar", "/h/u/.cezar/secrets", "/h/u/.vito-run/r1", "/h/u/.vito-run/r1/log/x", "/h/u/.colima"]) {
    assert.throws(() => sandboxMounts({ ...base, workspace }), VitoProxyError, workspace);
  }
});

test("a workspace containing the cezar-fork checkout is refused, one without it is not", () => {
  const exists = (p) => p === "/h/u/work/main/.scratch/cezar";
  assert.throws(() => sandboxMounts({ ...base, exists, workspace: "/h/u/work/main" }), /cezar/);
  assert.doesNotThrow(() => sandboxMounts({ ...base, exists, workspace: "/h/u/work/other" }));
});

test("the CA mount must be the public directory, not the proxy's key directory", () => {
  assert.throws(() => sandboxMounts({ ...base, workspace: "/h/u/work/proj", sandboxCaDir: "/h/u/.vito-run/r1/ca" }), VitoProxyError);
});
