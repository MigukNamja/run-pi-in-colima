import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IMAGEBUILD, cliLine, dockerfile, fakeHome, makeDf, runPimirrorScript, stubPi } from "./pimirror-helpers.mjs";

test("refresh (full) re-pins both install lines byte-identically to the template render", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0", "pi-agentsmd": "1.2.3" });
    const stub = stubPi(dir, "1.3.0");
    const before = dockerfile('"pi-web-access@0.43.0" "pi-agentsmd" ');
    const df = makeDf(dir, "Dockerfile", before);
    const r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} full`, {
      home,
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "changed\n");
    const after = readFileSync(df, "utf8");
    assert.equal(after, dockerfile('"pi-web-access@0.44.0" "pi-agentsmd@1.2.3" ', "@earendil-works/pi-coding-agent@1.3.0"),
      "re-pinned bytes must equal a fresh template render");
    assert.ok(after.includes('CMD ["sleep", "infinity"]'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh is idempotent: second run over a current file reports unchanged", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0" });
    const stub = stubPi(dir, "1.3.0");
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.44.0" ', "@earendil-works/pi-coding-agent@1.3.0"));
    const bytes1 = readFileSync(df);
    const r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} full`, {
      home,
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "unchanged\n", "a current file must not be rewritten");
    assert.ok(readFileSync(df).equals(bytes1), "unchanged must be a byte-no-op");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh (cli mode) patches only the CLI line — the AFK image has no loop", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = tmpdir();
    const stub = stubPi(dir, "2.0.0");
    const before = [
      "FROM node:22-bookworm",
      cliLine("@earendil-works/pi-coding-agent"),
      'CMD ["sleep", "infinity"]',
      "",
    ].join("\n");
    const df = makeDf(dir, "Dockerfile.afk", before);
    const r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} cli`, {
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "changed\n");
    assert.equal(readFileSync(df, "utf8"),
      ["FROM node:22-bookworm", cliLine("@earendil-works/pi-coding-agent@2.0.0"), 'CMD ["sleep", "infinity"]', ""].join("\n"));
    const interactive = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const r2 = runPimirrorScript(`pimirror_refresh ${JSON.stringify(interactive)} cli`, {
      env: { PATH: `${stub}:${process.env.PATH}` },
    });
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(readFileSync(interactive, "utf8").includes('"pi-web-access@0.43.0"'), "cli mode must not touch the loop line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("full mode against a loop-less Dockerfile dies loudly (wrong mode for the shape)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const df = makeDf(dir, "Dockerfile.afk", dockerfile("", "@earendil-works/pi-coding-agent").replace(/^RUN cd .*\n/m, ""));
    const before = readFileSync(df);
    const r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /extension install line not found/);
    assert.match(r.stderr, /bin\/init-repo\.sh/);
    assert.ok(readFileSync(df).equals(before), "file untouched on failure");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh dies on a missing install line or missing file, leaving the tree untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const corrupt = makeDf(dir, "corrupt", dockerfile('"pi-web-access@0.43.0" ').replace(/^RUN npm install -g .*\n/m, ""));
    const bytes = readFileSync(corrupt);
    let r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(corrupt)} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pi CLI install line not found/);
    assert.ok(readFileSync(corrupt).equals(bytes), "atomicity: a failed refresh must not write");

    r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(join(dir, "nope"))} full`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /missing — run bin\/init-repo\.sh/);

    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const b2 = readFileSync(df);
    r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} wat`);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /mode must be full\|cli/);
    assert.ok(readFileSync(df).equals(b2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host version bump changes the hash-gate input bytes; unchanged host does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const stub = stubPi(dir, "1.3.0");
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" '));
    const hash = (home) =>
      runPimirrorScript(
        [
          `source ${JSON.stringify(IMAGEBUILD)}`,
          `pimirror_refresh ${JSON.stringify(df)} full >/dev/null`,
          `image_hash_compute ${JSON.stringify(df)}`,
        ].join("\n"),
        { home, env: { PATH: `${stub}:${process.env.PATH}` } },
      );
    const h1 = hash(fakeHome(join(dir, "h1"), { "pi-web-access": "0.44.0" }));
    assert.equal(h1.status, 0, h1.stderr);
    const h2 = hash(fakeHome(join(dir, "h2"), { "pi-web-access": "0.44.0" }));
    assert.equal(h2.stdout, h1.stdout, "same host state → same hash (no spurious rebuild)");
    const h3 = hash(fakeHome(join(dir, "h3"), { "pi-web-access": "0.45.0" }));
    assert.notEqual(h3.stdout, h1.stdout, "host drift → hash changes → the gate rebuilds");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the stamp survives a refresh (passthrough) and lands in the hash inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "pimirror-"));
  try {
    const home = fakeHome(dir, { "pi-web-access": "0.44.0" });
    const stub = stubPi(dir, "1.3.0");
    const sha = "c".repeat(64);
    const df = makeDf(dir, "Dockerfile", dockerfile('"pi-web-access@0.43.0" ') + `# render stamp: tpl Dockerfile.tpl sha256:${sha} — template changed? run bin/init-repo.sh\n`);
    const r = runPimirrorScript(`pimirror_refresh ${JSON.stringify(df)} full`, { home, env: { PATH: `${stub}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    const after = readFileSync(df, "utf8");
    assert.ok(after.includes(`sha256:${sha}`), "the stamp line must pass through a re-pin untouched");
    assert.ok(after.includes('"pi-web-access@0.44.0"'), "the re-pin still applies around the stamp");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
