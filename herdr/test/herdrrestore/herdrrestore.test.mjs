import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderedEntryPath } from "../../../harness/lib/renderedentry.mjs";
const BROKER_SRC = resolve(import.meta.dirname, "..", "..", "src", "herdr-broker", "herdr-broker.mjs");
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "herdr-broker", "herdr-broker.mjs");
const TPL_HERDR = resolve(import.meta.dirname, "..", "..", "..", "tui-run", "src", "tui-herdr.mts.tpl");
const TPL_SETUP = resolve(import.meta.dirname, "..", "..", "..", "tui-run", "src", "tui-setup.mts.tpl");
const LIVE_HERDR = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "tui-herdr.mts");
const LIVE_SETUP = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "tui-setup.mts");
const HERDR_SOURCES = [["tui-herdr.mts template", () => readFileSync(TPL_HERDR, "utf8")], ["live tui-herdr.mts", () => readFileSync(LIVE_HERDR, "utf8")]];
const SETUP_SOURCES = [["tui-setup.mts template", () => readFileSync(TPL_SETUP, "utf8")], ["live tui-setup.mts", () => readFileSync(LIVE_SETUP, "utf8")]];
const TUI_ENTRY = renderedEntryPath("tui.mts");

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(BROKER_SRC, "utf8"), "live .sandcastle/herdr-broker/herdr-broker.mjs must stay byte-identical to herdr/src/herdr-broker/herdr-broker.mjs");
});

test("§4 wiring: the herdr channel feeds the broker the host session dir, the sandbox-id path, and baked TERM/COLORTERM", () => {
  for (const [name, src] of HERDR_SOURCES) {
    const text = src();
    assert.match(text, /sessionsDir: sessionsDir\(\)/, `${name}: host-side session dir comes from the scaffold module`);
    assert.match(text, /containerIdPath: join\(dirname\(fileURLToPath\(import\.meta\.url\)\), "sandbox-id"\)/, `${name}: the id file lives on the bind mount next to the wrapper`);
    assert.match(text, /term: process\.env\.TERM/, `${name}: TERM mirrors the container env exactly`);
    assert.match(text, /colorterm: process\.env\.COLORTERM/, `${name}: COLORTERM mirrors the container env exactly`);
    assert.ok(!text.includes("herdrBroker: UndefinedVariable"), "sanity");
  }
});

test("the rendered entry (tui.mts) starts the herdr channel before the pi session boots", () => {
  const entry = readFileSync(TUI_ENTRY, "utf8");
  const channel = entry.indexOf("await startHerdrBrokerChannel(");
  const session = entry.indexOf("await runSession(");
  assert.ok(channel >= 0 && session > channel, "the channel — and the session-dir resolution it feeds — must be live before the session starts");
});

test("§4 wiring: the onSandboxReady hook publishes the container's docker id (its hostname) before pi can load", () => {
  const idHookRe = (surface) => surface.includes("template")
    ? /hostname > __SEAM_WORKSPACE__\/\.sandcastle\/sandbox-id 2>\/dev\/null; " \+\s*"true",/
    : /hostname > \/home\/agent\/workspace\/\.sandcastle\/sandbox-id 2>\/dev\/null; " \+\s*"true",/;
  for (const [name, src] of SETUP_SOURCES) {
    const text = src();
    assert.match(
      text,
      idHookRe(name),
      `${name}: the hook writes the docker id to the bind mount and stays exit-clean (the workspace path resolves through the #364 seam-contract placeholder in the template, composed in the rendered copy)`,
    );
  }
});
