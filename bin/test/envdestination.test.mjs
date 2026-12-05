import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { readAllFiles } from "../../harness/lib/readall.mjs";

const REPO = join(import.meta.dirname, "..", "..");

const DESTINATION_RE =
  /(paste|place|put|add|write|set)\b[^]{0,100}?(into|in|to)\s+\.sandcastle\/\.env/i;

const normalize = (s) =>
  s
    .replace(/<br\s*\/?>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/\s+/g, " ");

const scanTargets = () => {
  const paths = [];
  for (const f of readdirSync(join(REPO, "bin/lib/slice/tpl")).filter((f) => f.endsWith(".tpl")))
    paths.push(`bin/lib/slice/tpl/${f}`);
  for (const dir of ["bin", "bin/lib", "test/e2e", ".sandcastle"]) {
    for (const f of readdirSync(join(REPO, dir)).filter((f) => /\.(sh|mts|mjs|example)$/.test(f)))
      paths.push(`${dir}/${f}`);
  }
  paths.push("README.md");
  return paths.sort();
};

describe(".env value-destination guard (#354/#357)", () => {
  it("catches the shipped re-poison texts that re-valued .sandcastle/.env", () => {
    const incidents = [
      "Recovery: paste a fresh REUSABLE, EPHEMERAL tag:sandbox-agent-tag key into TAILSCALE_AUTHKEY= in .sandcastle/.env, then relaunch bin/tui.sh",
      "degraded: TAILSCALE_AUTHKEY is still a placeholder — paste a real key into .sandcastle/.env and relaunch bin/tui.sh",
    ];
    for (const text of incidents) assert.match(text, DESTINATION_RE);
  });

  it("tolerates descriptive and remediation phrasing without a paste destination", () => {
    const tolerated = [
      "if .sandcastle/.env still carries a valued GH_TOKEN= line, move the value to the store's forwards.env and leave the name-only line",
      "add GH_TOKEN=value to ~/.sandcastle-secrets/forwards.env (0600), or delete the line from .env, then run bin/tui.sh --preflight",
      "add a real GH_TOKEN=<token> line to the store's forwards.env on the host (~/.sandcastle-secrets/forwards.env, 0600), then run bin/tui.sh --preflight",
      "TAILSCALE_AUTHKEY: retired — delete the line from .env, then run bin/tui.sh --preflight (#1332 the store's vocabulary no longer carries it)",
      "delete the line(s) from .sandcastle/.env (the store owns the values), or re-run bin/migrate-proxy-stage1.sh",
      "Host with an old .sandcastle/.env: run bin/migrate-proxy-stage1.sh. Then re-run.",
    ];
    for (const text of tolerated) assert.doesNotMatch(text, DESTINATION_RE);
  });

  it("finds no value-destination instruction naming .sandcastle/.env anywhere in shipped text (#357: the store is the one source — no allowlist remains)", () => {
    const texts = readAllFiles(REPO, scanTargets());
    const offenders = [];
    for (const [p, buf] of texts) {
      const text = normalize(buf.toString("utf8"));
      for (const m of text.matchAll(new RegExp(DESTINATION_RE.source, "gi"))) {
        offenders.push(`${p}: …${m[0].slice(0, 90)}…`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("no shipped file references .env.example (#357: deleted outright — the credential-proxy store is the one manifest)", () => {
    assert.ok(!existsSync(join(REPO, "bin", "lib", "envexample.sh")), "envexample.sh is deleted from the lib");
    assert.ok(!existsSync(join(REPO, ".sandcastle", ".env.example")), "the rendered .env.example is deleted from the repo");
    const offenders = [];
    const texts = readAllFiles(REPO, scanTargets().filter((p) => !p.includes("test/e2e")));
    for (const [p, buf] of texts) {
      if (buf.toString("utf8").includes(".env.example")) offenders.push(p);
    }
    assert.deepEqual(offenders, []);
  });
});
