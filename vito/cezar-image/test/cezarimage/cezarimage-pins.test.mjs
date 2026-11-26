import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PIN_NAMES, parsePins, readPins, requirePins } from "../../src/cezarimage/cezarimage-pins.mjs";

const ROOT = resolve(import.meta.dirname, "../../../../");

test("the repo's pin files yield every pin the Dockerfile takes", () => {
  const run = (cmd, a) => {
    return spawnSync(cmd, a, { encoding: "utf8" }).stdout;
  };
  const text = run("bash", ["-c", 'cd "$1"; . bin/lib/gitleakspin.sh; . bin/lib/repowisepin.sh; printf "GITLEAKS_VERSION=%s\\nRW_VERSION=%s\\n" "$GITLEAKS_VERSION" "$(repowise_pin)"', "bash", ROOT]);
  const pins = parsePins(text);
  assert.match(pins.GITLEAKS_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(pins.RW_VERSION, /^\d+\.\d+\.\d+$/);
});

test("readPins refuses an unversioned pi package", () => {
  const out = PIN_NAMES.map((n) => `${n}=${n === "PI_CLI_PKG" ? "@earendil-works/pi-coding-agent" : "x"}`).join("\n");
  assert.throws(() => readPins({ repoRoot: "/r", run: () => out }), /PI_CLI_PKG/);
});

test("requirePins names the empty pin", () => {
  assert.throws(() => requirePins({}), /PI_CLI_PKG is empty/);
});
