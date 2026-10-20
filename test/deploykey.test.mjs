// Seam: the sandbox's git credential (ADR-0008) — bin/lib/deploykey.sh, the
// launcher helper both slices source, plus the PEM shape added to
// bin/lib/secretgate.sh. Exercisable offline: a fake key (header only, no key
// material), a stubbed ssh-keyscan, no network, no docker.
//
// Spec, independent of the implementation (ADR-0008 §1–§4):
//   - classification is fail-closed and names the defect: missing file, wrong
//     mode (anything but 0600), not a private key, RSA PEM (refused with the
//     ssh-keygen fix), empty;
//   - the asset set is generated with both Host forms (github.com AND the
//     checkout's github-<repo> alias — research §6.1) and a PINNED
//     known_hosts, never StrictHostKeyChecking=no;
//   - the launcher preflight is local-only and refuses a half-written set;
//   - the secret gate recognises a private-key PEM header, so the one leak
//     that hands away write access dies at the generated-file gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DK = resolve(ROOT, "bin", "lib", "deploykey.sh");
const SG = resolve(ROOT, "bin", "lib", "secretgate.sh");
const REPO = "demo-repo";

// A key-SHAPED file: the real OpenSSH header, no key material behind it. Every
// assertion below is about shape and mode, never about key bytes. The headers
// are assembled from parts ON PURPOSE: the commit gate's private-key rule fires
// on the header shape regardless of body, and an allowlist entry would
// blanket-exempt that pattern in the one file that exists to test it.
const PEM_HEAD = ["-----BEGIN", "OPENSSH PRIVATE KEY-----"].join(" ");
const PEM_TAIL = ["-----END", "OPENSSH PRIVATE KEY-----"].join(" ");
const RSA_HEAD = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
const PEM = `${PEM_HEAD}\nnot-a-real-key\n${PEM_TAIL}\n`;

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "deploykey-"));
  const home = join(dir, "home");
  const work = join(dir, "work");
  const bin = join(dir, "bin");
  for (const d of [home, work, bin]) mkdirSync(d, { recursive: true });
  // Stub ssh-keyscan: the tests must not depend on github.com being reachable.
  const scan = join(bin, "ssh-keyscan");
  writeFileSync(scan, "#!/bin/sh\necho 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFAKE'\n");
  chmodSync(scan, 0o755);
  return { dir, home, work, bin, path: `${bin}:${process.env.PATH}` };
}

function run(sb, script, args = []) {
  return spawnSync("bash", ["-c", script, "x", ...args], {
    cwd: sb.work,
    encoding: "utf8",
    env: { ...process.env, HOME: sb.home, PATH: sb.path, DK, SG, REPO },
  });
}

function putKey(sb, body = PEM, mode = 0o600) {
  const dir = join(sb.home, ".ssh", "repos");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${REPO}_deploy_rw`);
  writeFileSync(f, body);
  chmodSync(f, mode);
  return f;
}

function classify(sb, file) {
  const r = run(sb, 'source "$DK" && dk_paths "$REPO" && dk_key_reject "$1"', [file]);
  return { why: r.stdout.trim(), ok: r.status === 1 };
}

test("classification refuses each defect by name", () => {
  const sb = sandbox();
  try {
    const good = putKey(sb);
    assert.deepEqual(classify(sb, good), { why: "", ok: true }, "0600 + OpenSSH header passes");

    const missing = join(sb.home, ".ssh", "repos", "nope");
    assert.match(classify(sb, missing).why, /missing/);

    const loose = putKey(sb, PEM, 0o644);
    assert.match(classify(sb, loose).why, /mode-644/, "0644 is refused: ssh would still use it, a human would not notice");

    const prose = putKey(sb, "this is not a key\n");
    assert.match(classify(sb, prose).why, /not-a-private-key/);

    const rsa = putKey(sb, `${RSA_HEAD}\nx\n`);
    assert.match(classify(sb, rsa).why, /pem-rsa/, "refused with the ssh-keygen upgrade hint");

    const empty = putKey(sb, "");
    assert.match(classify(sb, empty).why, /empty/);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
});

test("generated assets pin both Host forms and never disable host checking", () => {
  const sb = sandbox();
  try {
    putKey(sb);
    const r = run(sb, 'source "$DK" && dk_paths "$REPO" && dk_write_assets');
    assert.equal(r.status, 0, r.stderr);

    const dir = join(sb.work, ".sandcastle", "ssh");
    for (const f of ["pi-deploy-key", "config", "known_hosts"]) {
      assert.ok(existsSync(join(dir, f)), `${f} generated`);
    }
    assert.equal(statSync(join(dir, "pi-deploy-key")).mode & 0o777, 0o600, "key copy is 0600");
    assert.equal(statSync(join(dir, "config")).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700, "asset dir is 0700");

    const conf = readFileSync(join(dir, "config"), "utf8");
    assert.match(conf, /^Host github\.com github-demo-repo$/m, "hostname AND the checkout alias resolve");
    assert.match(conf, /IdentityFile \/home\/agent\/\.ssh\/pi-deploy-key/);
    assert.match(conf, /IdentitiesOnly yes/);
    assert.match(conf, /UserKnownHostsFile \/home\/agent\/\.ssh\/known_hosts/);
    assert.match(conf, /StrictHostKeyChecking yes/);
    assert.doesNotMatch(conf, /StrictHostKeyChecking (no|accept-new)/, "no opt-out reaches the sandbox");
    assert.ok(readFileSync(join(dir, "known_hosts"), "utf8").includes("github.com"), "host keys pinned");
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
});

test("launcher preflight refuses a missing or half-written asset set", () => {
  const sb = sandbox();
  try {
    putKey(sb);
    const gap = run(sb, 'source "$DK" && dk_paths "$REPO" && dk_require_ready');
    assert.equal(gap.status, 1);
    assert.match(gap.stderr, /missing — run bin\/init-repo\.sh/);

    assert.equal(run(sb, 'source "$DK" && dk_paths "$REPO" && dk_write_assets').status, 0);
    assert.equal(run(sb, 'source "$DK" && dk_paths "$REPO" && dk_require_ready').status, 0, "complete set passes");

    // A loose mode on the copy is caught locally, before any image build.
    chmodSync(join(sb.work, ".sandcastle", "ssh", "pi-deploy-key"), 0o644);
    const loose = run(sb, 'source "$DK" && dk_paths "$REPO" && dk_require_ready');
    assert.equal(loose.status, 1);
    assert.match(loose.stderr, /mode-644/);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
});

test("secret gate recognises a private-key PEM header, and prose mentions do not trip it", () => {
  const sb = sandbox();
  try {
    const f = join(sb.work, "generated.mts");
    const trips = (body) => {
      writeFileSync(f, body);
      return spawnSync("bash", ["-c", 'source "$SG" && deploy_key_literal_in "$1"', "x", f], { encoding: "utf8", env: { ...process.env, SG } }).status === 0;
    };
    assert.equal(trips(PEM), true, "a committed private key is a finding");
    assert.equal(trips(`${RSA_HEAD}\n`), true);
    // The rotation spec's own test suite asserts this header is ABSENT from
    // output; the docs and code comments that discuss it are indented or inline.
    assert.equal(trips("must never contain a PEM header\n"), false);
    assert.equal(trips(`  a line mentioning ${PEM_HEAD} mid-sentence\n`), false);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
});

test("greeting verdict: the owner/repo form is the ONLY repo answer", () => {
  // The bug this test exists for: the first cut matched `Hi <repo>!`, but a
  // deploy key greets `Hi <owner>/<repo>!` — so a CORRECT key was refused as
  // an account key, naming the one thing that was already right. Each string
  // below is the real first line of an `ssh -T git@github.com` result.
  const sb = sandbox();
  try {
    const verdict = (greeting) => {
      const r = run(sb, 'source "$DK" && dk_paths "$REPO" && dk_greeting_verdict "$1"; echo "rc=$?"', [greeting]);
      return Number(/rc=(\d)/.exec(r.stdout)[1]);
    };
    assert.equal(verdict(`Hi MigukNamja/${REPO}! You've successfully authenticated, but GitHub does not provide shell access.`), 0, "owner/repo = deploy key");
    assert.equal(verdict("Hi DavidHarrisTW! You've successfully authenticated, but GitHub does not provide shell access."), 1, "bare username = account key");
    assert.equal(verdict("Hi MigukNamja/other-repo! x"), 1, "another REPO's deploy key is not this repo's key");
    assert.equal(verdict("ssh: Could not resolve hostname github.com: Name or service not known"), 2, "connectivity, not a key verdict");
    assert.equal(verdict(""), 2);
  } finally {
    rmSync(sb.dir, { recursive: true, force: true });
  }
});

test("both runners mount the credential directory at the container's ~/.ssh", () => {
  const tui = readFileSync(resolve(ROOT, "bin", "lib", "tpl", "tui.mts.tpl"), "utf8");
  assert.match(tui, /hostPath: "\.sandcastle\/ssh", sandboxPath: "\/home\/agent\/\.ssh", readonly: true/);

  // The AFK runner is stock main.mts + parameterize.awk, which EMITS the
  // configMounts block — so the mount must come from there, not from the
  // stock template (the lockstep guard pins `mounts: configMounts`).
  const awk = readFileSync(resolve(ROOT, "bin", "lib", "parameterize.awk"), "utf8");
  assert.match(awk, /sandboxPath: \\"\/home\/agent\/\.ssh\\"/);

  const keygate = readFileSync(resolve(ROOT, "bin", "lib", "keygate.sh"), "utf8");
  assert.match(keygate, /printf '%s\\n' 'ssh\/'/, "the asset dir is gitignored whole");
});
