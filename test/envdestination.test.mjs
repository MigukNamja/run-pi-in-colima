import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(import.meta.dirname, "..");

const DESTINATION_RE =
  /(paste|place|put|add|write|set)\b[^]{0,100}?(into|in|to)\s+\.sandcastle\/\.env/i;

const normalize = (s) =>
  s
    .replace(/<br\s*\/?>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ");

const ALLOWED_BY_FILE = [
  {
    file: "README.md",
    fragments: [
      "Paste the keys the copied providers derive into .sandcastle/.env",
      "and GH_TOKEN into .sandcastle/.env",
    ],
  },
  {
    file: "bin/chief.sh",
    fragments: ["set HERDR_SOCKET_PATH in .sandcastle/.env"],
  },
];

const scanTargets = () => {
  const paths = [];
  for (const f of readdirSync(join(REPO, "bin/lib/tpl")).filter((f) => f.endsWith(".tpl")))
    paths.push(join(REPO, "bin/lib/tpl", f));
  for (const dir of ["bin", "bin/lib", "test/e2e", ".sandcastle"]) {
    for (const f of readdirSync(join(REPO, dir)).filter((f) => /\.(sh|mts|mjs|example)$/.test(f)))
      paths.push(join(REPO, dir, f));
  }
  paths.push(join(REPO, "README.md"));
  return paths.sort();
};

describe(".env value-destination guard (#354)", () => {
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
      "Run 1 writes .sandcastle/.env from the canonical template and refuses to provision",
      "add GH_TOKEN=value to ~/.sandcastle-secrets/forwards.env (0600), or delete the line from .env, then run bin/tui.sh --preflight",
      "add a real TAILSCALE_AUTHKEY=<key> line to the store's forwards.env on the host (~/.sandcastle-secrets/forwards.env, 0600), then relaunch bin/tui.sh",
      "those values live in the store's forwards.env instead and .sandcastle/.env keeps only name-only markers",
    ];
    for (const text of tolerated) assert.doesNotMatch(text, DESTINATION_RE);
  });

  it("finds no value-destination instruction naming .sandcastle/.env in shipped text, beyond the README's pinned bootstrap lines", () => {
    const offenders = [];
    for (const p of scanTargets()) {
      const text = normalize(readFileSync(p, "utf8"));
      for (const m of text.matchAll(new RegExp(DESTINATION_RE.source, "gi"))) {
        const snippet = m[0];
        const allowed = ALLOWED_BY_FILE.find(
          (a) => p.endsWith(a.file) && a.fragments.some((f) => snippet.includes(f)),
        );
        if (allowed) continue;
        offenders.push(`${p}: …${snippet.slice(0, 90)}…`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("keeps the allowlisted bootstrap fragments pinned (drift re-flags)", () => {
    for (const a of ALLOWED_BY_FILE) {
      const text = normalize(readFileSync(join(REPO, a.file), "utf8"));
      for (const f of a.fragments)
        assert.ok(text.includes(f), `allowlisted fragment missing from ${a.file}: ${f}`);
    }
  });
});
