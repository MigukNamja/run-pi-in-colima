import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerfile, hostSettings, makeDf, runPimirrorScript } from "./pimirror-helpers.mjs";

test("#157 host_pkgs parses the settings.json package set: scheme + version stripped, scope-safe, sibling keys ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      [
        "{",
        '  "theme": "dark",',
        '  "packages": [',
        '    "npm:pi-web-access@0.44.0",',
        '    "npm:@shuhaowu/pi-tps-report@0.1.2",',
        '    "pi-agentsmd",',
        '    "git+https://example.com/x.git"',
        '  ],',
        '  "count": 4,',
        '  "note": "packages mentioned in prose must not leak"',
        "}",
        "",
      ].join("\n"),
    );
    const r = runPimirrorScript("pimirror_host_pkgs", { home });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), [
      "pi-web-access",
      "@shuhaowu/pi-tps-report",
      "pi-agentsmd",
      "git+https://example.com/x.git",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 host_pkgs rc semantics: explicit empty array is data (rc 0, empty); absent file and missing key are not (rc 1)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const empty = hostSettings(join(dir, "empty"), '{"packages": []}\n');
    const r0 = runPimirrorScript("pimirror_host_pkgs", { home: empty });
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(r0.stdout, "", "an explicit empty packages array means the host removed everything — data, not absence");

    const noKey = hostSettings(join(dir, "nokey"), '{"theme": "dark"}\n');
    const r1 = runPimirrorScript("pimirror_host_pkgs", { home: noKey });
    assert.equal(r1.status, 1, "no packages key = nothing to compare, not an empty set");
    assert.equal(r1.stdout, "");
    assert.match(r1.stderr, /no packages key in .*settings\.json — drift check skipped/, "disablement is visible — a schema rename must not silence the check silently");

    const r2 = runPimirrorScript("pimirror_host_pkgs", { home: join(dir, "absent") });
    assert.equal(r2.status, 1, "absent settings.json = nothing to compare");
    assert.equal(r2.stdout, "");
    assert.equal(r2.stderr, "", "an absent file is a normal degraded host — silent");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 PIMIRROR_HOST_SETTINGS override: tests and probes never need to touch a live HOME", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const settings = join(dir, "my-settings.json");
    writeFileSync(settings, '{"packages": ["npm:pi-web-access@0.44.0"]}\n');
    const r = runPimirrorScript(`PIMIRROR_HOST_SETTINGS=${JSON.stringify(settings)} pimirror_host_pkgs`, { home: join(dir, "empty-home") });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), ["pi-web-access"], "the override wins over HOME");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 rendered_names re-parses the rendered list through the shared strip; empty placeholder is empty; missing line dies with the remedy", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const r = runPimirrorScript(`pimirror_rendered_names ${JSON.stringify(df)}`, { home: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.split("\n").filter(Boolean), ["pi-web-access", "@shuhaowu/pi-tps-report"]);

    const emptyList = makeDf(dir, "Dockerfile-empty", dockerfile('"" '));
    const r2 = runPimirrorScript(`pimirror_rendered_names ${JSON.stringify(emptyList)}`, { home: dir });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "");

    const shapeDrift = makeDf(dir, "Dockerfile-bad", "FROM node:22-bookworm\n");
    const r3 = runPimirrorScript(`pimirror_rendered_names ${JSON.stringify(shapeDrift)}`, { home: dir });
    assert.equal(r3.status, 1, "a Dockerfile without the install line is shape drift");
    assert.match(r3.stderr, /run bin\/init-repo\.sh to re-render/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
