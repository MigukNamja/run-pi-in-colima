import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LIB, dockerfile, hostSettings, makeDf, runPimirrorScript } from "./pimirror-helpers.mjs";

test("#157 drift: same set (versions aside) is 'same' — membership only, versions never fire the note", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:pi-web-access@0.99.0", "npm:@shuhaowu/pi-tps-report"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const before = readFileSync(df);
    const r = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "same");
    assert.equal(r.stderr, "", "agreement is silent — the note fires on membership drift only");
    assert.ok(before.equals(readFileSync(df)), "drift is a note, never a build trigger: the Dockerfile bytes must not move");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: a host-side ADD is named with the repo-owned-list remedy (not 'just re-run init-repo.sh')", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:pi-web-access@0.44.0", "npm:pi-newpkg@1.0.0"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));
    const before = readFileSync(df);
    const r = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "drift");
    assert.match(r.stderr, /pi-newpkg/);
    assert.match(r.stderr, /NPM_EXTENSIONS in bin\/init-repo\.sh/);
    assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
    assert.ok(!/just re-run/.test(r.stderr), "the remedy must name the array edit — a bare re-run cannot pick up a new package");
    assert.ok(before.equals(readFileSync(df)), "byte-no-op: the note must not rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: a host-side REMOVE is named, and both directions fire together", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = hostSettings(
      join(dir, "h"),
      '{"packages": ["npm:@shuhaowu/pi-tps-report@0.1.2", "npm:pi-newpkg@1.0.0"]}\n',
    );
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" "@shuhaowu/pi-tps-report@0.1.2" '));
    const r = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "drift");
    assert.match(r.stderr, /no longer on your host: pi-web-access/);
    assert.match(r.stderr, /missing from the image: pi-newpkg/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 drift: explicit empty host array is drift (everything removed); absent file and missing key are 'same'", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" '));

    const empty = hostSettings(join(dir, "empty"), '{"packages": []}\n');
    const r0 = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home: empty });
    assert.equal(r0.status, 0, r0.stderr);
    assert.equal(r0.stdout.trim(), "drift");
    assert.match(r0.stderr, /no longer on your host: pi-web-access/);

    const noKey = hostSettings(join(dir, "nokey"), '{"theme": "dark"}\n');
    const r1 = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home: noKey });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stdout.trim(), "same");

    const r2 = runPimirrorScript(`pimirror_drift ${JSON.stringify(df)}`, { home: join(dir, "absent") });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim(), "same");
    assert.equal(r2.stderr, "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#157 wiring: bin/tui.sh calls the drift check; bin/afk.sh must NOT (the AFK image bakes no extensions); the provision report states the rule", () => {
  const tui = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "tui.sh"), "utf8");
  assert.match(tui, /pimirror_drift "\$DF"/, "the interactive launcher diffs host settings.json against the rendered list");
  assert.match(tui, /AFK launcher\n# skips this by design/, "the AFK-skip rationale must live at the call site");
  const afk = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "afk.sh"), "utf8");
  assert.doesNotMatch(afk, /pimirror_drift/, "the AFK image has no extension list to drift (pruned stock)");
  const slice = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "interactiveslicelib", "renderdocker.sh"), "utf8");
  assert.match(slice, /NPM_EXTENSIONS in bin\/init-repo\.sh/, "the provision report states that the list is repo-owned (#157 option 3)");
});

test("#666 the entry sources the topic modules from its own dir; every pimirror function is defined exactly once across the set", () => {
  const entry = readFileSync(LIB, "utf8");
  const files = ["pimirror.sh", "pimirrorlib/pkg.sh", "pimirrorlib/drift.sh", "pimirrorlib/refresh.sh"];
  const defs = new Map();
  for (const f of files) {
    const src = readFileSync(resolve(LIB, "..", f), "utf8");
    if (f !== "pimirror.sh") assert.equal([...entry.matchAll(new RegExp(`^source "\\$PIMIRROR_DIR/${f}" \\|\\| return 1$`, "gm"))].length, 1, `${f} sourced exactly once from its own dir`);
    for (const m of src.matchAll(/^(pimirror_\w+)\(\)/gm)) defs.set(m[1], [...(defs.get(m[1]) ?? []), f]);
  }
  assert.deepEqual([...defs.entries()].filter(([, s]) => s.length > 1), [], "one definition site per pimirror function");
  assert.deepEqual([...entry.matchAll(/^(pimirror_\w+)\(\)/gm)].map((m) => m[1]), ["pimirror_stamp_line", "pimirror_stamp_append", "pimirror_stamp_ok"], "the stamp trio stays in the entry with the render-stamp constants");
});
