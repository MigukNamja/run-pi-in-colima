import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
const BROKER_SRC = resolve(import.meta.dirname, "..", "src", "herdr-broker.mjs");
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", ".sandcastle", "herdr-broker.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "..", "tui-run", "src", "tui.mts.tpl");
const LIVE_TUI = resolve(import.meta.dirname, "..", "..", ".sandcastle", "tui.mts");
const RUN_SOURCES = [["tui.mts template", () => readFileSync(TPL_TUI_MTS, "utf8")], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(BROKER_SRC, "utf8"), "live .sandcastle/herdr-broker.mjs must stay byte-identical to herdr/src/herdr-broker.mjs");
});

test("§4 wiring: tui.mts feeds the broker the host session dir, the sandbox-id path, and baked TERM/COLORTERM", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    assert.match(text, /sessionsDir: sessionsDir\(\)/, `${name}: host-side session dir comes from the scaffold module`);
    assert.match(text, /containerIdPath: join\(dirname\(fileURLToPath\(import\.meta\.url\)\), "sandbox-id"\)/, `${name}: the id file lives on the bind mount next to the wrapper`);
    assert.match(text, /term: process\.env\.TERM/, `${name}: TERM mirrors the container env exactly`);
    assert.match(text, /colorterm: process\.env\.COLORTERM/, `${name}: COLORTERM mirrors the container env exactly`);
    assert.ok(!text.includes("herdrBroker: UndefinedVariable"), "sanity");
  }
});

test("§4 wiring: the onSandboxReady hook publishes the container's docker id (its hostname) before pi can load", () => {
  const idHookRe = (surface) => surface === "tui.mts template"
    ? /hostname > __SEAM_WORKSPACE__\/\.sandcastle\/sandbox-id 2>\/dev\/null; " \+\s*"true",/
    : /hostname > \/home\/agent\/workspace\/\.sandcastle\/sandbox-id 2>\/dev\/null; " \+\s*"true",/;
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    assert.match(
      text,
      idHookRe(name),
      `${name}: the hook writes the docker id to the bind mount and stays exit-clean (the workspace path resolves through the #364 seam-contract placeholder in the template, composed in the rendered copy)`,
    );
  }
});
