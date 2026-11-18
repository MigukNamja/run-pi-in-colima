/**
 * Seam: .github/scripts/test/noegress-env.test.mjs — the docker rung's container environment: the host's
 * temp root never crosses, the env is constructed from the allowlist so locale, PATH,
 * executable paths, cert bundle and git config never cross (#613), and esbuild is handed
 * the binary for the container's platform, never the host's.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrapArgv, containerBinaryPath } from "../../../.github/scripts/egress-deny.mjs";

test("#613: the docker wrap never forwards the host's temp root — the container's own /tmp is the only temp dir that can exist there", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {
    TMPDIR: "/var/folders/nn/kqjtnnpj7flfgwl6l3xrm98h0000gn/T",
    TMP: "/var/host-tmp",
    TEMP: "/var/host-temp",
  });
  const flags = argv.join(" ");
  assert.match(flags, /-e TMPDIR=\/tmp(\s|$)/, "the container gets a temp root that exists inside it");
  assert.doesNotMatch(flags, /var\/folders/, "a macOS per-user temp path cannot resolve in a Linux container — every mkdtemp fixture would die ENOENT");
  assert.doesNotMatch(flags, /var\/host-tmp/, "TMP is a temp root too, never forwarded");
  assert.doesNotMatch(flags, /var\/host-temp/, "TEMP is a temp root too, never forwarded");
});

test("#613: the docker wrap constructs the container env — the host's locale, PATH, executable paths, cert bundle and git config never cross", () => {
  const plan = {
    mode: "docker",
    mechanism: "docker",
    image: "sandcastle:run-pi-in-colima-afk",
    root: "/Users/host/repo",
    cwd: "/Users/host/repo",
    aliasMount: true,
    workdir: "/home/agent/workspace",
    extraMount: null,
    shadows: [],
    containerName: "sandcastle-egress-9-ab",
    probe: {},
  };
  const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, {
    LC_ALL: "en_US.UTF-8",
    LC_CTYPE: "en_US.UTF-8",
    LANG: "en_US.UTF-8",
    LANGUAGE: "en_US",
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    PWD: "/Users/host/repo",
    GIT_DIR: "/Users/host/repo/.git",
    ESBUILD_BINARY_PATH: "/Users/host/repo/node_modules/@esbuild/darwin-arm64/bin/esbuild",
    NODE_EXTRA_CA_CERTS: "/Users/host/.pi/agent/certs/ca.pem",
    NODE_OPTIONS: "--require /Users/host/repo/.github/scripts/suite-guard.mjs",
    TERM: "xterm-256color",
  });
  const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
  const flags = argv.join(" ");
  assert.ok(envFlags.includes("LC_ALL=C.UTF-8"), "an ungenerated host locale prints one setlocale warning per child bash and every byte-silence assertion reads it as noise");
  assert.doesNotMatch(flags, /en_US/, "no host locale value reaches the container");
  assert.doesNotMatch(flags, /opt\/homebrew/, "the container resolves its own PATH — a macOS PATH names directories it does not have");
  assert.doesNotMatch(flags, /darwin-arm64/, "the host's ESBUILD_BINARY_PATH names a binary the container cannot exec — it resolves its own platform from the tree");
  assert.doesNotMatch(flags, /certs\/ca\.pem/, "the container is offline, so a host cert bundle is a path that cannot be read and a warning on every child");
  assert.doesNotMatch(flags, /GIT_DIR/, "host git state never crosses; the wrap pins only safe.directory");
  assert.ok(envFlags.includes("GIT_CONFIG_VALUE_0=/Users/host/repo"), "the mounted tree is declared safe by the wrap, not by the host's git config");
  assert.ok(envFlags.includes("NODE_OPTIONS=--require /Users/host/repo/.github/scripts/suite-guard.mjs"), "the suite guard rides a path inside the mounted tree, so it still resolves");
  assert.doesNotMatch(flags, /TERM=xterm/, "TERM is not on the env allowlist — the container's TAP output needs no terminal, and the dropped line names it (#615)");
});

test("#613: the docker wrap hands esbuild the binary for the container's platform, never the host's", () => {
  const dir = mkdtempSync(join(tmpdir(), "egress-esbuild-"));
  try {
    const hostBin = join(dir, "node_modules", "@esbuild", "darwin-arm64", "bin", "esbuild");
    const guestBin = join(dir, "node_modules", "@esbuild", "linux-arm64", "bin", "esbuild");
    mkdirSync(join(hostBin, ".."), { recursive: true });
    mkdirSync(join(guestBin, ".."), { recursive: true });
    writeFileSync(hostBin, "");
    assert.equal(containerBinaryPath(hostBin, "linux-arm64", "darwin-arm64"), null, "a host binary with no container sibling is dropped, never forwarded");
    writeFileSync(guestBin, "");
    assert.equal(containerBinaryPath(hostBin, "linux-arm64", "darwin-arm64"), guestBin, "the sibling path resolves inside the container, because the tree is mounted at its own path too");
    assert.equal(containerBinaryPath(hostBin, null, "darwin-arm64"), null, "an unprobed container platform forwards nothing rather than a guess");
    assert.equal(containerBinaryPath("/tmp/nowhere/esbuild", "linux-arm64", "darwin-arm64"), null, "a path with no platform component is not rewritten");

    const plan = {
      mode: "docker",
      mechanism: "docker",
      image: "sandcastle:run-pi-in-colima-afk",
      root: "/Users/host/repo",
      cwd: "/Users/host/repo",
      aliasMount: true,
      workdir: "/home/agent/workspace",
      extraMount: null,
      shadows: [],
      containerName: "sandcastle-egress-9-ab",
      containerPlatform: `${process.platform}-${process.arch}`,
      probe: {},
    };
    const local = join(dir, "node_modules", "@esbuild", `${process.platform}-${process.arch}`, "bin", "esbuild");
    mkdirSync(join(local, ".."), { recursive: true });
    writeFileSync(local, "");
    const argv = wrapArgv(["node", "--test", "a.test.mjs"], plan, { ESBUILD_BINARY_PATH: local });
    const envFlags = argv.filter((a, i) => i > 0 && argv[i - 1] === "-e");
    assert.ok(envFlags.includes(`ESBUILD_BINARY_PATH=${local}`), "a platform sibling that exists in the mounted tree is passed at its own path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

