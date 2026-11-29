import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { launch, npxLog, refusalLine, rmFixtureSync, sandbox } from "./keygate-helpers.mjs";

const CASES = [
  {
    name: "store absent (#357: launching fails closed)",
    store: { store: null },
    key: "no credential-proxy store at", reason: "bin/bootstrap-store.sh", extra: ["bin/migrate-proxy-stage1.sh", "the store is the one credential source"],
  },
  {
    name: "GH_TOKEN missing from the store's forwards.env",
    store: { forwards: "TAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\n" },
    key: "GH_TOKEN", reason: "not supplied by", extra: ["add GH_TOKEN=value to", "the one source of the value in proxy mode"],
  },
  {
    name: "provider key line pasted into .env (proxy mode is names-only)",
    env: "GREENPT_API_KEY=sk_valid_key\n",
    key: "GREENPT_API_KEY", reason: "in proxy mode the runner must never see these names", extra: ["keys belong in the credential-proxy store", "delete the line(s) from .sandcastle/.env"],
  },
  {
    name: "provider key value pasted into forwards.env (#343)",
    store: { forwards: "GH_TOKEN=ghp_valid_token\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-fixture-value\nGREENPT_API_KEY=sk_valid_key\n" },
    key: "GREENPT_API_KEY", reason: "provider key line(s) for [GREENPT_API_KEY] in", extra: ["nothing that names a provider key may ride the declared-name forward list", "provider keys never forward"],
  },
];

for (const c of CASES) {
  for (const script of ["afk.sh", "tui.sh"]) {
    test(`refusal matrix / ${c.name} → ${script} refuses, build never invoked`, () => {
      const dir = sandbox(c.env ?? null, c.store ?? {});
      try {
        const r = launch(dir, script);
        assert.equal(r.status, 1, `expected refusal, got rc=${r.status}; stderr: ${r.stderr}`);
        const line = refusalLine(r);
        assert.ok(line, "refusal must go to stderr as an ERROR line");
        assert.ok(line.includes(c.key), `refusal must name the violated gate: ${line}`);
        assert.ok(line.includes(c.reason), `refusal must state the reason (${c.reason}): ${line}`);
        for (const frag of c.extra) assert.ok(line.includes(frag), `refusal must carry: ${frag}: ${line}`);
        assert.ok(line.includes("re-run"), `refusal must state the fix: ${line}`);
        const secret = (c.env ?? c.store?.forwards ?? "").match(/ghp_valid_token|sk_valid_key/);
        if (secret) assert.ok(!r.stderr.includes(secret[0]) && !r.stdout.includes(secret[0]), "the value must never be echoed");
        assert.deepEqual(npxLog(dir), [], "the image build must never be invoked on a refused launch");
      } finally {
        rmFixtureSync(dir);
      }
    });
  }
}

for (const c of CASES) {
  test(`refusal text is identical between the AFK and interactive launchers / ${c.name}`, () => {
    const a = sandbox(c.env ?? null, c.store ?? {});
    const t = sandbox(c.env ?? null, c.store ?? {});
    try {
      const norm = (r) => (refusalLine(r) ?? "").replace(/keygate-[A-Za-z0-9]+\/home/g, "<FIXTURE>/home");
      const la = launch(a, "afk.sh");
      assert.equal(norm(la), norm(launch(t, "tui.sh")), "refusal wording must be single-sourced in the module");
      assert.match(refusalLine(la), /ERROR: /, "the module owns the refusal rendering in both launchers");
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(t, { recursive: true, force: true });
    }
  });
}
