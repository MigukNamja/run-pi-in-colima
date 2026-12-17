import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderedEntryPath } from "../../../harness/lib/renderedentry.mjs";
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "herdr-broker", "herdr-broker.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "..", "..", "tui-run", "src", "tui.mts.tpl");
const TPL_HERDR = resolve(import.meta.dirname, "..", "..", "..", "tui-run", "src", "tui-herdr.mts.tpl");
const TPL_LAUNCH = resolve(import.meta.dirname, "..", "..", "..", "tui-run", "src", "tui-launch.mts");
const LIVE_TUI = renderedEntryPath("tui.mts");
const LIVE_HERDR = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "tui-herdr.mts");
const LIVE_LAUNCH = resolve(import.meta.dirname, "..", "..", "..", ".sandcastle", "tui-launch.mts");

const GUARD_DELETES = ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY", "GH_TOKEN", "TAILSCALE_AUTHKEY"].map((k) => `delete process.env.${k};`).join("\n");
const renderTpl = (tpl) => {
  const r = spawnSync(
    "bash",
    [
      "-c",
      "set -euo pipefail\n" +
      'cd "$1"\n' +
      "source bin/lib/slice/render.sh\n" +
      "source bin/lib/seamcontract.sh\n" +
      'tmp="$(mktemp)"\n' +
      'render_template "$tmp" "$2" "MODEL_REF=greenpt/glm-5.3-flash" "THINKING=medium" "IMAGE=sandcastle:run-pi-in-colima" "GUARD_DELETES=$3" $(seam_tui_render_values)\n' +
      'cat "$tmp"; rm -f "$tmp"\n',
      "render", resolve(import.meta.dirname, "..", "..", ".."), tpl, GUARD_DELETES,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`render of ${tpl} failed: ${r.stderr}`);
  return r.stdout;
};

const RUN_SOURCES = [["tui-herdr.mts template", () => readFileSync(TPL_HERDR, "utf8")], ["live tui-herdr.mts", () => readFileSync(LIVE_HERDR, "utf8")]];
const TUI_SOURCES = [["tui.mts template", () => readFileSync(TPL_TUI_MTS, "utf8")], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];
const RENDERED_TUI_MTS = renderTpl(TPL_TUI_MTS);
const RENDERED_HERDR = renderTpl(TPL_HERDR);

const RUN_GUARANTEED_SOURCES = [["tui.mts template (rendered)", () => RENDERED_TUI_MTS], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];
const RUN_GUARANTEED_LAUNCH = [["tui-launch.mts source (rendered)", () => renderTpl(TPL_LAUNCH)], ["live tui-launch.mts", () => readFileSync(LIVE_LAUNCH, "utf8")]];

test("#334: the delete-guard survives in generated tui.mts (no host-env inheritance)", () => {
  for (const [name, src] of RUN_GUARANTEED_SOURCES) {
    const text = src();
    const missing = GUARD_DELETES.split("\n").filter((line) => !text.includes(line));
    assert.deepEqual(
      missing,
      [],
      `${name}: the delete guard must stay (provider keys are the interim muzzle until #334; GH_TOKEN/TAILSCALE_AUTHKEY deletes keep the dist resolveEnv fallback from re-importing ambient host values for declared-empty names — the forwards map supplies the container copy at the options.env layer, which is applied after resolution) — missing: ${missing.join(" | ")}`,
    );
    assert.ok(!text.includes("__GUARD_DELETES__"), `${name}: no surviving placeholder may remain`);
  }
  for (const [name, src] of RUN_GUARANTEED_LAUNCH) {
    assert.match(src(), /env: \{ \.\.\.passthroughEnv, \.\.\.forwarded, \.\.\.\(githubRw\?\.env \?\? \{\}\) \},/, `${name}: the planEnv forwards map merges over the passthrough env (#337, #327)`);
  }
  const tpl = readFileSync(TPL_TUI_MTS, "utf8");
  assert.match(tpl, /^__GUARD_DELETES__$/m, "the template must carry the render-time guard placeholder");
  assert.ok(!tpl.includes("delete process.env.GREENPT_API_KEY"), "the template must not hardcode a provider guard");
});

test("§3.3: container env gains ONLY the run-scoped channel triple, sourced from the broker object — never host env", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    const assignments = [...text.matchAll(/passthroughEnv\.(HERDR_[A-Z_]+) = ([^;]+);/g)].map((m) => m[1]);
    assert.deepEqual(
      assignments.sort(),
      ["HERDR_BROKER_ADDR", "HERDR_BROKER_TOKEN", "HERDR_CHANNEL_MARKER", "HERDR_ENV", "HERDR_FORK_DEBUG", "HERDR_PANE_ID"],
      `${name}: exactly the run-scoped channel vars plus the opt-in fork-debug path are injected`,
    );
    assert.match(text, /passthroughEnv\.HERDR_BROKER_TOKEN = herdrBroker\.token;/, `${name}: token comes from the broker's per-run mint, not process.env`);
    assert.match(text, /passthroughEnv\.HERDR_BROKER_ADDR = herdrBroker\.addr;/, `${name}: addr comes from the bound listener, not process.env`);
    assert.ok(!/process\.env\.HERDR_BROKER_TOKEN/.test(text.replace("socketPath: process.env.HERDR_SOCKET_PATH || \"\",", "")), `${name}: no host HERDR_* value is inherited into the container`);
  }
  const mod = readFileSync(LIVE_MODULE, "utf8");
  assert.ok(!/process\.env/.test(mod), "the broker module must read no env itself — the caller injects everything");
});

test("broker tier wiring: in-process start before the container boots, fail-closed scrape gate, shared teardown", () => {
  for (const [name, src] of TUI_SOURCES) {
    const text = src();
    const channelStart = text.indexOf("await startHerdrBrokerChannel(");
    const interactiveStart = text.indexOf("await runSession(");
    assert.ok(channelStart >= 0, `${name}: the herdr channel (broker + env delivery) must start in tui.mts`);
    assert.ok(interactiveStart > channelStart, `${name}: the broker binds BEFORE the container boots (the channel env is baked for a live listener)`);
    assert.match(text, /onUpstreamFailure: \(\) => herdrLadder\?\.engageFallback\(\)/, `${name}: engage signal #1 is wired broker→ladder in the entry that owns the ladder (spec §5.2)`);
    assert.match(text, /startHerdrLadder\(\{\n    broker: herdrBroker,/, `${name}: the ladder owns the tier selection — the fork is the single broker-tier writer, the fallback runs only when the broker failed (spec §5.2/§5.3)`);
    assert.match(text, /herdrLadder\?\.stop\(\);/, `${name}: the ladder shares the TUI teardown and releases BOTH sources (spec §5.5)`);
    assert.match(text, /herdrBroker\?\.stop\(\);/, `${name}: the broker shares the TUI teardown (no daemon, spec §3.1)`);
  }
});

test("broker tier wiring: the herdr channel module starts the broker gated on the Herdr pane and dials the pinned gateway", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    const brokerStart = text.indexOf("await startHerdrBroker(");
    assert.ok(brokerStart >= 0, `${name}: the broker must be started in the herdr channel module`);
    assert.match(text, /const herdrBroker = herdrActive && !attachTarget\n\s+\? await startHerdrBroker\(/, `${name}: the broker is gated byte-for-byte on the Herdr pane — inert outside one, and on an attach (no container boot, #234)`);
    assert.match(text, /onUpstreamFailure,/, `${name}: the broker takes the caller's engage hook — the ladder it must engage lives in tui.mts, not this module (spec §5.2)`);
    assert.match(text, /dialHost: "192\.168\.5\.2",/, `${name}: the container dials colima's pinned user-v2 gateway — no LAN bind, ever`);
    assert.match(text, /herdr-broker\.mjs/, `${name}: the channel module imports the shipped broker module`);
  }
});

test("#117: BROKER_LOG resolves module-absolute from a non-root cwd (no stray tree)", () => {
  for (const [name, text] of [["tui-herdr.mts template (rendered)", RENDERED_HERDR], ["live tui-herdr.mts", readFileSync(LIVE_HERDR, "utf8")]]) {
    const decl = text.match(/const BROKER_LOG = ([^;]+);/);
    assert.ok(decl, `${name}: BROKER_LOG declaration found`);
    const mkdirArg = text.match(/mkdirSync\(([^,]+), \{ recursive: true \}\);/);
    assert.ok(mkdirArg, `${name}: the log-dir mkdirSync found`);
    const dir = mkdtempSync(join(tmpdir(), "brokerlog-"));
    const modPath = join(dir, "scaffold", ".sandcastle", "tui.mts");
    const cwd = join(dir, "elsewhere");
    mkdirSync(dirname(modPath), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(modPath, text);
    const script = `
      import { dirname, join } from "node:path";
      import { fileURLToPath } from "node:url";
      const modUrl = ${JSON.stringify(pathToFileURL(modPath).href)};
      const resolveExpr = (raw) => {
        const expr = raw.split("import.meta.url").join("MODURL");
        return new Function("dirname", "join", "fileURLToPath", "MODURL", '"use strict"; return (' + expr + ");")(
          dirname, join, fileURLToPath, modUrl,
        );
      };
      console.log(JSON.stringify({
        brokerLog: resolveExpr(${JSON.stringify(decl[1])}),
        mkdirTarget: resolveExpr(${JSON.stringify(mkdirArg[1])}.split("BROKER_LOG").join(${JSON.stringify(decl[1])})),
      }));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", cwd });
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    const out = JSON.parse(r.stdout.trim());
    const logsDir = join(dirname(modPath), "logs");
    assert.ok(
      out.brokerLog === join(logsDir, "herdr-broker.log"),
      `${name}: the audit log must resolve module-absolute (${logsDir}/herdr-broker.log) — got ${JSON.stringify(out.brokerLog)}`,
    );
    assert.ok(!out.brokerLog.startsWith(cwd), `${name}: never a cwd-relative stray — got ${out.brokerLog}`);
    assert.equal(out.mkdirTarget, logsDir, `${name}: the mkdir target is the log's directory beside the module`);
    rmSync(dir, { recursive: true, force: true });
  }
});
