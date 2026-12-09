import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PIN_NAMES, parsePins, readPins, requirePins } from "../../src/cezarimage/cezarimage-pins.mjs";

const ROOT = resolve(import.meta.dirname, "../../../..");

test("the repo's pin files yield every pin the Dockerfile takes", () => {
  const run = (cmd, a) => {
    return spawnSync(cmd, a, { encoding: "utf8" }).stdout;
  };
  const text = run("bash", ["-c", 'cd "$1"; . bin/lib/gitleakspin.sh; . bin/lib/repowisepin.sh; . bin/lib/npmpin.sh; . bin/lib/markdownpin.sh; printf "GITLEAKS_VERSION=%s\\nRW_VERSION=%s\\nNPM_VERSION=%s\\nMARKDOWN_VERSION=%s\\n" "$GITLEAKS_VERSION" "$(repowise_pin)" "$NPM_VERSION" "$MARKDOWN_VERSION"', "bash", ROOT]);
  const pins = parsePins(text);
  assert.match(pins.GITLEAKS_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(pins.RW_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(pins.NPM_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(pins.MARKDOWN_VERSION, /^\d+\.\d+\.\d+$/);
});

test("readPins returns the repo's npm pin", () => {
  const run = (cmd, a) => spawnSync(cmd, a, { encoding: "utf8" }).stdout;
  assert.equal(readPins({ repoRoot: ROOT, run }).NPM_VERSION, "12.2.3");
});

test("readPins returns md2html's markdown pin, and requirePins refuses a floating one", () => {
  const run = (cmd, a) => spawnSync(cmd, a, { encoding: "utf8" }).stdout;
  assert.match(readPins({ repoRoot: ROOT, run }).MARKDOWN_VERSION, /^\d+\.\d+\.\d+$/);
  const ok = Object.fromEntries(PIN_NAMES.map((n) => [n, n === "PI_CLI_PKG" ? "@a/b@1.0.0" : n === "WEB_ACCESS_PKG" ? "pi-web-access@0.48.0" : "3.10.2"]));
  for (const bad of ["", "3.10", ">=3.7", "latest"]) {
    assert.throws(() => requirePins({ ...ok, MARKDOWN_VERSION: bad }), /MARKDOWN_VERSION/, bad);
  }
});

test("requirePins refuses an empty or malformed npm pin", () => {
  const ok = Object.fromEntries(PIN_NAMES.map((n) => [n, n === "PI_CLI_PKG" ? "@a/b@1.0.0" : n === "WEB_ACCESS_PKG" ? "pi-web-access@0.48.0" : n === "MARKDOWN_VERSION" ? "3.10.2" : "x"]));
  assert.throws(() => requirePins({ ...ok, NPM_VERSION: "" }), /NPM_VERSION is empty/);
  for (const bad of ["12", "12.2", "latest", "^12.2.3", "12.2.3-rc.1"]) {
    assert.throws(() => requirePins({ ...ok, NPM_VERSION: bad }), /NPM_VERSION must be MAJOR\.MINOR\.PATCH/, bad);
  }
  assert.doesNotThrow(() => requirePins({ ...ok, NPM_VERSION: "12.2.3" }));
});

test("readPins refuses an unversioned pi package", () => {
  const out = PIN_NAMES.map((n) => `${n}=${n === "PI_CLI_PKG" ? "@earendil-works/pi-coding-agent" : "x"}`).join("\n");
  assert.throws(() => readPins({ repoRoot: "/r", run: () => out }), /PI_CLI_PKG/);
});

test("requirePins names the empty pin", () => {
  assert.throws(() => requirePins({}), /PI_CLI_PKG is empty/);
});

test("requirePins refuses an unversioned or foreign web access package", () => {
  const ok = Object.fromEntries(PIN_NAMES.map((n) => [n, n === "PI_CLI_PKG" ? "@a/b@1.0.0" : n === "WEB_ACCESS_PKG" ? "pi-web-access@0.48.0" : "12.2.3"]));
  for (const bad of ["pi-web-access", "pi-web-access@", "pi-web-access@^0.48.0", "evil@0.48.0"]) {
    assert.throws(() => requirePins({ ...ok, WEB_ACCESS_PKG: bad }), /WEB_ACCESS_PKG must pin a version/, bad);
  }
});

test("the host without pi-web-access still pins the default version", () => {
  const run = (cmd, a) => spawnSync(cmd, a, { encoding: "utf8", env: { ...process.env, HOME: "/nonexistent" } }).stdout;
  assert.equal(readPins({ repoRoot: ROOT, run }).WEB_ACCESS_PKG, "pi-web-access@0.48.0");
});
